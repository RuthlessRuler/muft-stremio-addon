/** Full scrape of MX Player's free catalog: movies, shows, seasons, episodes, playlist facts. */
import { CDN_BASE } from "../config.js";
import { parseMaster, type PlaylistFacts } from "../hls.js";
import type { Http } from "../http.js";
import type { MxEpisode, MxTitle, MxVideo } from "../types.js";
import { createMxApi, type MxApi, type MxRaw } from "./api.js";

export interface ScrapeDeps {
  http: Http;
  userId: string;
  log?: (msg: string) => void;
}

const yearOf = (raw: MxRaw): number | null => {
  const y = Number(String(raw.releaseDate ?? "").slice(0, 4));
  return y > 1900 ? y : null;
};

function credits(contributors: MxRaw[] | null | undefined) {
  const directors: string[] = [];
  const actors: string[] = [];
  for (const c of contributors ?? []) {
    const list = c.type === "director" ? directors : c.type === "actor" ? actors : null;
    if (list && c.name && !list.includes(c.name)) list.push(c.name);
  }
  return { directors, actors };
}

/**
 * Relative HLS path on the MX CDN. Most titles carry it in stream.hls; about 84 movies
 * (provider "thirdParty", name "prime") carry an absolute URL in stream.thirdParty.hlsUrl
 * on the same CDN. URLs on any other host are ignored.
 */
function hlsPath(raw: MxRaw): string | null {
  const hls = raw.stream?.hls;
  const own = hls?.high ?? hls?.main ?? hls?.base;
  if (own) return own;
  const third = raw.stream?.thirdParty?.hlsUrl;
  if (typeof third === "string" && third.startsWith(CDN_BASE)) return third.slice(CDN_BASE.length);
  return null;
}

const NO_FACTS: PlaylistFacts = { maxHeight: null, subtitleLangs: [] };
/** Builds run weekly: each show is fully re-checked once every REFRESH_WEEKS builds. */
const REFRESH_WEEKS = 4;
const WEEK_MS = 7 * 86_400_000;

/**
 * Whether a cached show is due for a full re-check (catches changes its episode counts don't show,
 * e.g. an episode turning DRM or a new video path). Keyed by week, so weekly builds on a fixed
 * weekday still rotate through every show; the hash spreads shows evenly across the weeks.
 */
export function inRefreshBucket(mxId: string, date: Date): boolean {
  let hash = 0;
  for (const ch of mxId) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return (hash + Math.floor(date.getTime() / WEEK_MS)) % REFRESH_WEEKS === 0;
}

export interface ScrapeOptions {
  limit?: number;
  /** Shows whose episodes can't be fetched are skipped; abort above this share (default 10%). */
  maxShowFailureRate?: number;
  /** Titles from the previous build; unchanged shows and playlists are reused from here. */
  cache?: MxTitle[];
  now?: Date;
}

export async function scrapeCatalog(deps: ScrapeDeps, opts: ScrapeOptions = {}): Promise<MxTitle[]> {
  const api = createMxApi(deps.http, deps.userId);
  const log = deps.log ?? (() => {});
  const limit = opts.limit ?? Infinity;
  const now = opts.now ?? new Date();
  const titles: MxTitle[] = [];

  const cachedShows = new Map((opts.cache ?? []).filter((t) => t.kind === "series").map((t) => [t.mxId, t]));
  const knownFacts = new Map<string, PlaylistFacts>();
  for (const t of opts.cache ?? []) {
    for (const v of [t.video, ...(t.episodes ?? [])]) {
      // Saved before fixed qualities existed: no playlist parts, so read the playlist again (once).
      if (v && !v.drm && v.playlist) {
        knownFacts.set(v.hls, { maxHeight: v.maxHeight, subtitleLangs: v.subtitleLangs, playlist: v.playlist });
      }
    }
  }

  async function facts(hls: string): Promise<PlaylistFacts> {
    const known = knownFacts.get(hls);
    if (known) return known; // same path, same playlist
    try {
      return parseMaster(await deps.http.getText(CDN_BASE + hls));
    } catch {
      return NO_FACTS; // a missing playlist only costs the label, not the title
    }
  }

  let reused = 0;
  let showsSeen = 0;
  const showFailures: string[] = [];
  for (const type of ["1", "2"] as const) {
    for (let page = 0; titles.length < limit; page++) {
      const { items, next } = await api.browse(type, page);
      for (const raw of items) {
        if (titles.length >= limit) break;
        if (type === "1") {
          titles.push(await movie(api, raw, facts));
          continue;
        }
        showsSeen++;
        const cached = cachedShows.get(String(raw.id));
        const fingerprint = `${raw.childCount ?? "?"}:${raw.videoCount ?? "?"}`;
        if (cached && cached.fingerprint === fingerprint && !inRefreshBucket(cached.mxId, now)) {
          titles.push({ ...cached, ...pick(base(raw, "series"), ["title", "languages", "publisher", "webUrl"]) });
          reused++;
          continue;
        }
        try {
          titles.push({ ...(await series(api, raw, facts)), fingerprint, scrapedAt: now.toISOString() });
        } catch (e) {
          // One show failing (network blip) shouldn't sink the build; keep its last good copy if any.
          showFailures.push(`${raw.title}: ${(e as Error).message}`);
          log(`skipped show "${raw.title}"${cached ? " (kept cached copy)" : ""}: ${(e as Error).message}`);
          if (cached) titles.push(cached);
        }
      }
      log(`browse type ${type} page ${page}: ${titles.length} titles so far (${reused} shows reused)`);
      if (!items.length || !next) break;
    }
  }
  const maxRate = opts.maxShowFailureRate ?? 0.1;
  if (showsSeen && showFailures.length / showsSeen > maxRate) {
    throw new Error(`${showFailures.length} of ${showsSeen} shows failed to load (e.g. ${showFailures[0]}); MX may be down or blocking.`);
  }
  return titles;
}

function pick<T extends object, K extends keyof T>(obj: T, keys: K[]): Pick<T, K> {
  return Object.fromEntries(keys.map((k) => [k, obj[k]])) as Pick<T, K>;
}

function base(raw: MxRaw, kind: MxTitle["kind"]): MxTitle {
  return {
    mxId: String(raw.id),
    kind,
    title: String(raw.title ?? ""),
    year: yearOf(raw),
    runtimeSec: typeof raw.duration === "number" && raw.duration > 0 ? raw.duration : null,
    languages: Array.isArray(raw.languages) ? raw.languages : [],
    directors: [],
    actors: [],
    publisher: raw.publisher?.name ?? null,
    webUrl: String(raw.webUrl ?? ""),
  };
}

async function movie(api: MxApi, raw: MxRaw, facts: (hls: string) => Promise<PlaylistFacts>): Promise<MxTitle> {
  const title = base(raw, "movie");
  let source = raw;
  if (!raw.contributors?.length) source = { ...raw, ...(await api.detail("movie", title.mxId)) };
  Object.assign(title, credits(source.contributors));
  const hls = hlsPath(source);
  if (hls) {
    const drm = source.stream?.drmProtect === true;
    title.video = { mxId: title.mxId, hls, drm, ...(drm ? NO_FACTS : await facts(hls)) };
  }
  return title;
}

async function series(api: MxApi, raw: MxRaw, facts: (hls: string) => Promise<PlaylistFacts>): Promise<MxTitle> {
  const title = base(raw, "series");
  title.runtimeSec = null;
  const episodes: MxEpisode[] = [];
  const allCredits: MxRaw[] = [];
  let firstEpisodeYear: number | null = null;

  // MX lists newest season first; walk them in order so "first episode" means S1E1.
  const seasons = (await api.seasons(title.mxId)).sort((a, b) => a.sequence - b.sequence);
  for (const season of seasons) {
    for (const ep of await api.seasonEpisodes(season.id)) {
      allCredits.push(...(ep.contributors ?? []));
      firstEpisodeYear ??= yearOf(ep);
      const hls = hlsPath(ep);
      if (!hls) continue;
      const drm = ep.stream?.drmProtect === true;
      // Every episode has its own quality ladder (resolutions, bitrates, tracks), so read each one.
      const video: MxVideo = { mxId: String(ep.id), hls, drm, ...(drm ? NO_FACTS : await facts(hls)) };
      const durationSec = typeof ep.duration === "number" && ep.duration > 0 ? ep.duration : null;
      episodes.push({ ...video, season: season.sequence, episode: Number(ep.sequence), durationSec });
    }
  }
  Object.assign(title, credits(allCredits));
  title.year ??= firstEpisodeYear;
  title.episodes = episodes.sort((a, b) => a.season - b.season || a.episode - b.episode);
  return title;
}
