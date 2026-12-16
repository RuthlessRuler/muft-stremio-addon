/**
 * Writes public/ (addon, fixed-quality playlists, site) from the build's data. `npm run render`
 * re-creates public/ from the committed data/ files alone — no MX, TMDB or JustWatch calls — so a
 * redeploy never re-scrapes MX.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { CLIP_MAX_SEC } from "./config.js";
import { writeAddon } from "./publish/addon.js";
import { writeSite } from "./publish/site.js";
import type { EpisodeMap, MxTitle, TitleMapping } from "./types.js";

/** Short promos filed as movies: neither matched nor listed on the site. */
export const isClip = (t: MxTitle) => t.kind === "movie" && t.runtimeSec !== null && t.runtimeSec < CLIP_MAX_SEC;

export interface RenderInput {
  titles: MxTitle[];
  mappings: TitleMapping[];
  episodeMaps: Map<string, EpisodeMap>;
  buildTime: Date;
  releaseTime?: Date;
  publicUrl?: string;
}

export function renderPublic(publicDir: string, siteDir: string, input: RenderInput) {
  rmSync(publicDir, { recursive: true, force: true });
  mkdirSync(publicDir, { recursive: true });
  const addon = writeAddon(publicDir, input);
  const site = writeSite(publicDir, siteDir, { ...input, publishedMxIds: addon.publishedMxIds });
  return { addon, site };
}

// ---------------------------------------------------------------- committed data files

/** The MX scrape, one title per line so weekly git diffs show which titles changed. */
export function writeCatalog(path: string, titles: MxTitle[]) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `[\n${titles.map((t) => JSON.stringify(t)).join(",\n")}\n]\n`);
}

export function readCatalog(path: string): MxTitle[] {
  return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : [];
}

/** Per MX show: TMDB "season:episode" → MX episode id, plus the build time it belongs to. */
interface EpisodesFile {
  builtAt: string;
  shows: Record<string, Record<string, string>>;
}

export function writeEpisodes(path: string, maps: Map<string, EpisodeMap>, buildTime: Date) {
  const shows: EpisodesFile["shows"] = {};
  for (const [mxId, map] of [...maps].sort(([a], [b]) => a.localeCompare(b))) {
    shows[mxId] = Object.fromEntries([...map].map(([key, ep]) => [key, ep.mxId]));
  }
  const body: EpisodesFile = { builtAt: buildTime.toISOString(), shows };
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(body, null, 1));
}

function readEpisodes(path: string, titles: MxTitle[]): { buildTime: Date; maps: Map<string, EpisodeMap> } {
  const file: EpisodesFile = JSON.parse(readFileSync(path, "utf8"));
  const byShow = new Map(titles.map((t) => [t.mxId, t]));
  const maps = new Map<string, EpisodeMap>();
  for (const [mxId, entries] of Object.entries(file.shows)) {
    const episodes = new Map((byShow.get(mxId)?.episodes ?? []).map((e) => [e.mxId, e]));
    const map: EpisodeMap = new Map();
    for (const [key, epId] of Object.entries(entries)) {
      const ep = episodes.get(epId);
      if (ep) map.set(key, ep);
    }
    maps.set(mxId, map);
  }
  return { buildTime: new Date(file.builtAt), maps };
}

export interface DataPaths {
  publicDir: string;
  siteDir: string;
  catalogFile: string;
  mappingFile: string;
  episodesFile: string;
}

/**
 * public/ from data/ only. releaseTime stamps the manifest version (default: the data's build time,
 * so a re-render reproduces the build byte for byte); the CLI passes the current time.
 */
export function renderFromData(paths: DataPaths, publicUrl?: string, releaseTime?: Date) {
  const titles = readCatalog(paths.catalogFile).filter((t) => !isClip(t));
  const mappings: TitleMapping[] = JSON.parse(readFileSync(paths.mappingFile, "utf8"));
  const { buildTime, maps } = readEpisodes(paths.episodesFile, titles);
  return renderPublic(paths.publicDir, paths.siteDir, { titles, mappings, episodeMaps: maps, buildTime, releaseTime, publicUrl });
}

/**
 * The site's public address for stream URLs and the manifest logo (MUFT_PUBLIC_URL, e.g. the
 * GitHub Pages URL the deploy workflow passes in). Unset: none, i.e. the local preview server.
 */
export function publicUrlFromEnv(env: Record<string, string | undefined>): string | undefined {
  return env.MUFT_PUBLIC_URL?.replace(/\/$/, "") || undefined;
}

// ---------------------------------------------------------------- CLI

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { process.loadEnvFile(".env"); } catch { /* no .env */ }
  const r = renderFromData({
    publicDir: resolve("public"), siteDir: resolve("site"), catalogFile: resolve("data/catalog.json"),
    mappingFile: resolve("data/mapping.json"), episodesFile: resolve("data/episodes.json"),
  }, publicUrlFromEnv(process.env), new Date());
  console.log(`stream URLs point at ${publicUrlFromEnv(process.env) ?? "the local preview server"}`);
  console.log(`public/: ${r.addon.files} addon files (${r.addon.playlists} playlists), ${r.addon.publishedMxIds.size} titles ready`);
}
