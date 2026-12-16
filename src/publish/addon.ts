/**
 * Writes the static Stremio addon: manifest, catalogs, one JSON file per movie/episode and a
 * single-quality playlist per video and quality (q/…). Stream files are named exactly as Stremio
 * requests them (`tt…:1:2.json`, `tmdb:123.json`), so a plain static host serves them with no
 * rewrites. Titles Muft doesn't have get the host's 404, which Stremio treats as no streams.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ADDON_ID, ADDON_NAME, CDN_BASE, LOCAL_PUBLIC_URL, STREMIO_ADDONS_CONFIG } from "../config.js";
import { singleQualityPlaylist } from "../hls.js";
import { normTitle, stripLangLabel } from "../match/normalize.js";
import type { EpisodeMap, Kind, MxTitle, MxVideo, TitleMapping } from "../types.js";

export interface AddonInput {
  titles: MxTitle[];
  mappings: TitleMapping[];
  /** Per MX show id: TMDB "season:episode" → MX episode. */
  episodeMaps: Map<string, EpisodeMap>;
  buildTime: Date;
  /** Stamped into the manifest version; defaults to buildTime. `npm run render` passes the render time. */
  releaseTime?: Date;
  /** Where the site is served; stream URLs point at its q/ playlists. Defaults to the local server. */
  publicUrl?: string;
}

export interface AddonOutput {
  files: number;
  /** Single-quality playlists written under q/. */
  playlists: number;
  /** Published stream file path → HLS paths it serves (for diffs and health checks). */
  streamIndex: Record<string, string[]>;
  /** MX titles that ended up with at least one playable stream. */
  publishedMxIds: Set<string>;
}

interface Variant { title: MxTitle; video: MxVideo; order: number }

export function writeAddon(outDir: string, input: AddonInput): AddonOutput {
  const writeText = (rel: string, text: string) => {
    const p = join(outDir, rel);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, text);
  };
  const write = (rel: string, data: unknown) => writeText(rel, JSON.stringify(data));
  const publicUrl = (input.publicUrl ?? LOCAL_PUBLIC_URL).replace(/\/$/, "");
  const writtenPlaylists = new Set<string>();
  write("manifest.json", manifest(input.releaseTime ?? input.buildTime, publicUrl));

  /** One stream per offered quality, each pointing at a playlist that holds only that quality. */
  const streamsFor = ({ title, video }: Variant) => {
    const description = title.languages.join(", ") + (video.subtitleLangs.includes("en") ? "\nEnglish subtitles" : "");
    const group = `muft-${normTitle(title.languages.join("-"))}`;
    const parts = video.playlist;
    if (!parts?.qualities.length) {
      // Qualities unknown (playlist couldn't be read): MX's own playlist still plays, adaptively.
      return [{ name: "MX Player\nAuto", description, url: CDN_BASE + video.hls, behaviorHints: { bingeGroup: group } }];
    }
    const key = playlistKey(video.hls);
    const base = CDN_BASE + video.hls.slice(0, video.hls.lastIndexOf("/") + 1);
    return parts.qualities.map((q) => {
      const rel = `q/${key}/${q.height}.m3u8`;
      if (!writtenPlaylists.has(rel)) {
        writeText(rel, singleQualityPlaylist(parts, q.height, base)!);
        writtenPlaylists.add(rel);
      }
      return {
        name: `MX Player\n${q.height}p`,
        description,
        url: `${publicUrl}/${rel}`,
        // Autoplay of the next episode keeps both the language version and the quality.
        behaviorHints: { bingeGroup: `${group}-${q.height}p` },
      };
    });
  };

  const order = new Map(input.titles.map((t, i) => [t.mxId, i]));
  const byMx = new Map(input.titles.map((t) => [t.mxId, t]));

  // Group MX titles by the TMDB title they map to: language versions share one file.
  const groups = new Map<string, { kind: Kind; tmdbId: number; imdbId: string | null; year: number | null; titles: MxTitle[] }>();
  for (const m of input.mappings) {
    const t = byMx.get(m.mxId);
    if (!t) continue;
    const key = `${m.kind}:${m.tmdbId}`;
    const g = groups.get(key) ?? { kind: m.kind, tmdbId: m.tmdbId, imdbId: null, year: null, titles: [] };
    g.imdbId ??= m.imdbId;
    g.year ??= m.year;
    g.titles.push(t);
    groups.set(key, g);
  }

  const streamIndex: Record<string, string[]> = {};
  const publishedMxIds = new Set<string>();
  let files = 0;

  const publish = (paths: string[], variants: Variant[]) => {
    const playable = variants
      .filter((v) => !v.video.drm)
      .sort((a, b) => b.title.languages.length - a.title.languages.length || a.order - b.order);
    if (!playable.length) return;
    const body = { streams: playable.flatMap(streamsFor) };
    for (const p of paths) {
      write(p, body);
      streamIndex[p] = playable.map((v) => v.video.hls);
      files++;
    }
    for (const v of playable) publishedMxIds.add(v.title.mxId);
  };

  for (const g of groups.values()) {
    if (g.kind === "movie") {
      const variants = g.titles.filter((t) => t.video).map((t) => ({ title: t, video: t.video!, order: order.get(t.mxId)! }));
      const paths = [...(g.imdbId ? [`stream/movie/${g.imdbId}.json`] : []), `stream/movie/tmdb:${g.tmdbId}.json`];
      publish(paths, variants);
      continue;
    }
    const keys = new Set(g.titles.flatMap((t) => [...(input.episodeMaps.get(t.mxId)?.keys() ?? [])]));
    for (const key of keys) {
      const variants = g.titles.flatMap((t) => {
        const ep = input.episodeMaps.get(t.mxId)?.get(key);
        return ep ? [{ title: t, video: ep, order: order.get(t.mxId)! }] : [];
      });
      const paths = [...(g.imdbId ? [`stream/series/${g.imdbId}:${key}.json`] : []), `stream/series/tmdb:${g.tmdbId}:${key}.json`];
      publish(paths, variants);
    }
  }

  // Catalogs: browsable rows in Stremio, and the titles listing sites test streams with (without
  // a catalog they test well-known films MX doesn't have and report "no streams").
  // Ids: IMDb (Stremio's Cinemeta shows the page) or, for titles IMDb doesn't have, "tmdb:<id>",
  // whose pages come from a TMDB meta addon the user has installed (TMDB Addon, AIOMetadata).
  for (const cat of CATALOGS) {
    const seen = new Set<string>();
    const metaId = (g: { imdbId: string | null; tmdbId: number }) => g.imdbId ?? `tmdb:${g.tmdbId}`;
    const entries = [...groups.values()]
      .filter((g) => g.kind === cat.type && g.titles.some((t) => publishedMxIds.has(t.mxId)))
      .filter((g) => !seen.has(metaId(g)) && seen.add(metaId(g)))
      .map((g) => ({ g, name: displayName(g.titles, order) }))
      .sort((a, b) => (b.g.year ?? 0) - (a.g.year ?? 0) || a.name.localeCompare(b.name));
    const metas = entries.map(({ g, name }) => ({
      id: metaId(g),
      type: cat.type,
      name,
      ...(g.year ? { releaseInfo: String(g.year) } : {}),
      // Poster images are keyed by IMDb id; TMDB-only cards show their name until opened.
      ...(g.imdbId ? { poster: `https://images.metahub.space/poster/medium/${g.imdbId}/img` } : {}),
      posterShape: "poster",
    }));
    for (let skip = 0; skip === 0 || skip < metas.length; skip += CATALOG_PAGE) {
      const path = skip === 0 ? `catalog/${cat.type}/${cat.id}.json` : `catalog/${cat.type}/${cat.id}/skip=${skip}.json`;
      write(path, { metas: metas.slice(skip, skip + CATALOG_PAGE) });
      files++;
    }
  }

  write("streams-index.json", streamIndex);
  return { files: files + writtenPlaylists.size, playlists: writtenPlaylists.size, streamIndex, publishedMxIds };
}

const CATALOG_PAGE = 100;
const CATALOGS = [
  { type: "movie", id: "muft-movies", name: "MX Player films", extra: [{ name: "skip" }] },
  { type: "series", id: "muft-series", name: "MX Player series", extra: [{ name: "skip" }] },
] as const;

/** The catalog name: the MX title with the most languages (usually the original), minus "(Hindi)"-style labels. */
function displayName(titles: MxTitle[], order: Map<string, number>): string {
  const best = [...titles].sort((a, b) => b.languages.length - a.languages.length || order.get(a.mxId)! - order.get(b.mxId)!)[0];
  return stripLangLabel(best.title) || best.title;
}

/** "video/<hash>/<n>/hls/h264_high.m3u8" → "<hash>/<n>"; anything unexpected → a safe flattened name. */
export function playlistKey(hls: string): string {
  const m = /^video\/([0-9a-z]+)\/(\d+)\/hls\/[^/]+$/i.exec(hls);
  return m ? `${m[1]}/${m[2]}` : hls.replace(/[^0-9a-z]+/gi, "_");
}

/** version 1.<yyyymmdd>.<hhmm> (UTC) of the release time, so every deploy (code or data) moves it forward. */
function manifest(releaseTime: Date, publicUrl: string) {
  const d = releaseTime.toISOString();
  const ymd = Number(d.slice(0, 10).replaceAll("-", ""));
  const hm = Number(d.slice(11, 13) + d.slice(14, 16));
  return {
    id: ADDON_ID,
    version: `1.${ymd}.${hm}`,
    name: ADDON_NAME,
    description: "Indian films and series from MX Player's free catalog. Not affiliated with MX Player or Amazon.",
    resources: ["catalog", "stream"],
    types: ["movie", "series"],
    idPrefixes: ["tt", "tmdb:"],
    catalogs: CATALOGS,
    // Shown by Stremio and addon listings; must be a full URL (site/logo.png, copied into public/).
    logo: `${publicUrl}/logo.png`,
    // "Configure" button in Stremio: opens <base>/configure, which redirects to the install page.
    behaviorHints: { configurable: true, configurationRequired: false },
    stremioAddonsConfig: STREMIO_ADDONS_CONFIG,
  };
}
