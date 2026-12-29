/**
 * Weekly build: scrape MX → keep titles MX took offline whose streams still play → map titles →
 * map episodes → write public/ and reports/ → health check → save data/ (mapping, episode
 * numbering). The scrape itself is saved to data/catalog.json before matching. Everything in data/ is committed, so `npm run render` can redo public/ without the network.
 * Exits 1 (and saves no mapping) when a guard fails.
 */
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { CDN_BASE, HOST_PAUSE_MS, MAX_CATALOG_SHRINK, MAX_EPISODE_LENGTH_RATIO, MAX_HEALTH_FAILURE } from "./config.js";
import { checkStreams } from "./healthcheck.js";
import { createHttp } from "./http.js";
import { mxProxyFetch, proxyLabel } from "./proxy.js";
import { mapEpisodes } from "./match/episodes.js";
import { mapTitles, type Attempt, type Sources } from "./match/mapTitles.js";
import { createMxApi } from "./mx/api.js";
import { scrapeCatalog } from "./mx/scrape.js";
import { loadOverrides } from "./overrides.js";
import { applyVerified, loadVerified, VERIFIED_EVIDENCE } from "./verified.js";
import { diffStreamIndex, writeReports } from "./publish/reports.js";
import { isClip, publicUrlFromEnv, readCatalog, renderPublic, writeCatalog, writeEpisodes } from "./render.js";
import { imdbSuggest } from "./sources/imdbSuggest.js";
import { fetchJustWatchMx, type JustWatchTitle } from "./sources/justwatch.js";
import { createTmdb, type Tmdb } from "./sources/tmdb.js";
import type { EpisodeMap, MxEpisode, MxTitle, MxVideo, ReviewEntry, TitleMapping } from "./types.js";

export interface BuildPaths {
  publicDir: string;
  reportsDir: string;
  siteDir: string;
  mappingFile: string;
  overridesFile: string;
  /** The MX scrape (committed): the next build reuses unchanged shows and playlists from it. */
  catalogFile: string;
  /** Per series: TMDB episode numbering → MX episode (committed; lets render work offline). */
  episodesFile: string;
  /** Titles that failed to match, retried every 4th build instead of every build. */
  attemptsFile: string;
  /** Mappings checked against independent sources (ground truth). */
  verifiedFile: string;
}

type StreamIndex = Record<string, string[]>;

export interface BuildDeps {
  /** Scrapes MX; `cache` is the previous build's scrape (empty on a first build). */
  scrape(cache: MxTitle[]): Promise<MxTitle[]>;
  justWatch(): Promise<JustWatchTitle[]>;
  seoResolve: Sources["seoResolve"];
  imdbSuggest: Sources["imdbSuggest"];
  tmdb: Pick<Tmdb, "candidate" | "search" | "findByImdb" | "personCredits" | "seasons">;
  /** The live site's last status.json and streams-index.json, or null on a first build. */
  fetchPrevious(): Promise<{ status: { films: number; series: number }; streamIndex: StreamIndex } | null>;
  head(url: string): Promise<number>;
  now(): Date;
  log(msg: string): void;
  random?: () => number;
  /** Where the site is served (stream URLs point at its playlists); defaults to the local server. */
  publicUrl?: string;
  /** Keep titles MX took offline while their streams still play (default true; off for a partial scrape). */
  keepOffline?: boolean;
}

const playable = (t: MxTitle) => (t.kind === "movie" ? Boolean(t.video && !t.video.drm) : (t.episodes ?? []).some((e) => !e.drm));
const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)] : null;
};

export async function runBuild(paths: BuildPaths, deps: BuildDeps) {
  const log = deps.log;
  const buildTime = deps.now();
  const overrides = applyVerified(loadOverrides(paths.overridesFile), loadVerified(paths.verifiedFile));
  const readJson = <T>(file: string, fallback: T): T => (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : fallback);
  const prior = readJson<TitleMapping[]>(paths.mappingFile, []);
  const priorAttempts = readJson<Attempt[]>(paths.attemptsFile, []);
  const previous = await deps.fetchPrevious();

  log("scraping MX Player");
  const cache = readCatalog(paths.catalogFile);
  // A title MX lists again is no longer offline (the scrape copies cached shows as they were).
  const scraped = (await deps.scrape(cache)).map(({ offlineSince: _, ...t }) => t);
  // Short promos filed as movies are neither matched nor listed on the site.
  const clips = scraped.filter(isClip).length;
  const playableCount = scraped.filter((t) => !isClip(t) && playable(t)).length;
  // Checked on MX's own list, before offline titles are added back, so a partial scrape still fails.
  if (previous) {
    const before = previous.status.films + previous.status.series;
    if (playableCount < before * (1 - MAX_CATALOG_SHRINK)) {
      throw new Error(`Catalog shrank from ${before} to ${playableCount} titles; refusing to publish.`);
    }
  }
  const offline = deps.keepOffline === false ? [] : await stillPlaying(cache, scraped, deps.head, buildTime);
  if (offline.length) log(`kept ${offline.length} titles MX took offline whose streams still play`);
  // Saved before matching: the scrape is valid even if matching or the health check fails later.
  writeCatalog(paths.catalogFile, [...scraped, ...offline]);
  const titles = [...scraped, ...offline].filter((t) => !isClip(t));

  log(`mapping ${titles.length} titles`);
  const justWatch = await deps.justWatch();
  const { mappings, review, attempts } = await mapTitles(
    titles, prior,
    { justWatch, seoResolve: deps.seoResolve, imdbSuggest: deps.imdbSuggest, tmdb: deps.tmdb },
    overrides, log, { attempts: priorAttempts, now: buildTime },
  );

  log("mapping episodes");
  const byMx = new Map(titles.map((t) => [t.mxId, t]));
  const episodeMaps = new Map<string, EpisodeMap>();
  const episodeReview: ReviewEntry[] = [];
  /** Series published with some seasons left out because their episodes don't line up. */
  const partial: Array<{ mxId: string; title: string; skipped: string }> = [];
  for (const m of mappings.filter((x) => x.kind === "series")) {
    const t = byMx.get(m.mxId);
    if (!t?.episodes?.length) continue;
    try {
      // Re-cut series (e.g. 4 × 43 min vs TMDB's 19-min episodes) can't be mapped episode by episode.
      const mode = overrides.episodeMode[m.mxId];
      const mxLen = median(t.episodes.map((e) => e.durationSec ?? 0).filter((s) => s > 0));
      const tmdbLen = (await deps.tmdb.candidate("series", m.tmdbId)).runtimeSec;
      if (!mode && mxLen && tmdbLen && Math.max(mxLen, tmdbLen) / Math.min(mxLen, tmdbLen) > MAX_EPISODE_LENGTH_RATIO) {
        const min = (s: number) => `${Math.round(s / 60)} min`;
        episodeReview.push({ mxId: m.mxId, title: t.title, reason: `episodes: lengths differ (MX ~${min(mxLen)} vs TMDB ~${min(tmdbLen)})`, candidates: [] });
        continue;
      }
      const r = mapEpisodes(t.episodes, await deps.tmdb.seasons(m.tmdbId), overrides.episodeOffset[m.mxId], mode);
      if ("map" in r) {
        episodeMaps.set(m.mxId, r.map);
        if (r.skipped) partial.push({ mxId: m.mxId, title: t.title, skipped: r.skipped });
      }
      else episodeReview.push({ mxId: m.mxId, title: t.title, reason: `episodes: ${r.review}`, candidates: [] });
    } catch (e) {
      episodeReview.push({ mxId: m.mxId, title: t.title, reason: `episodes: error: ${(e as Error).message}`, candidates: [] });
    }
  }

  log("writing public/");
  const { addon, site } = renderPublic(paths.publicDir, paths.siteDir, { titles, mappings, episodeMaps, buildTime, publicUrl: deps.publicUrl });

  const settled = new Set(overrides.settled);
  const allReview = [...review, ...episodeReview].filter((r) => !settled.has(r.mxId));
  const evidence = (prefix: string) => mappings.filter((m) => m.evidence.startsWith(prefix)).length;
  const coverage = {
    builtAt: buildTime.toISOString(),
    mxTitles: scraped.length,
    clips,
    playableTitles: playableCount,
    offlineKept: offline.length,
    mapped: mappings.length,
    byEvidence: {
      justwatchLink: evidence("justwatch-link"),
      verified: evidence("verified:"),
      verifiedExternal: evidence(VERIFIED_EVIDENCE),
      override: evidence("override"),
    },
    withImdb: mappings.filter((m) => m.imdbId).length,
    tmdbOnly: mappings.filter((m) => !m.imdbId).length,
    published: addon.publishedMxIds.size,
    partialSeries: partial.length,
    streamFiles: addon.files - addon.playlists,
    playlists: addon.playlists,
    review: allReview.length,
    notOnTmdb: settled.size,
    site,
  };
  writeReports(paths.reportsDir, { review: allReview, coverage, streamIndex: addon.streamIndex, previousStreamIndex: previous?.streamIndex ?? null });
  writeFileSync(`${paths.reportsDir}/partial.json`, JSON.stringify(partial, null, 1));

  log("health check");
  const changes = diffStreamIndex(previous?.streamIndex ?? null, addon.streamIndex);
  const urlsOf = (keys: string[]) => keys.flatMap((k) => addon.streamIndex[k] ?? []).map((p) => CDN_BASE + p);
  const health = await checkStreams(urlsOf(Object.keys(addon.streamIndex)), urlsOf(changes.changed), deps.head, deps.random);
  if (health.checked && health.failed.length / health.checked > MAX_HEALTH_FAILURE) {
    throw new Error(`Health check failed: ${health.failed.length} of ${health.checked} streams did not return 200 (e.g. ${health.failed[0]}).`);
  }

  mkdirSync(dirname(paths.mappingFile), { recursive: true });
  writeFileSync(paths.mappingFile, JSON.stringify(mappings, null, 1));
  writeFileSync(paths.attemptsFile, JSON.stringify(attempts, null, 1));
  writeEpisodes(paths.episodesFile, episodeMaps, buildTime);
  log(`done: ${addon.publishedMxIds.size} titles published, ${allReview.length} in review`);
  return { coverage, health };
}

/**
 * Titles from the last build that MX no longer lists, kept while its CDN still serves them: a movie
 * if its playlist answers, a series with just the episodes whose playlists answer.
 */
async function stillPlaying(cache: MxTitle[], scraped: MxTitle[], head: BuildDeps["head"], now: Date): Promise<MxTitle[]> {
  const listed = new Set(scraped.map((t) => t.mxId));
  const since = now.toISOString().slice(0, 10);
  const plays = async (v: MxVideo) => !v.drm && (await head(CDN_BASE + v.hls)) === 200;
  const kept: MxTitle[] = [];
  for (const t of cache) {
    if (listed.has(t.mxId) || isClip(t)) continue;
    if (t.kind === "movie") {
      if (t.video && (await plays(t.video))) kept.push({ ...t, offlineSince: t.offlineSince ?? since });
      continue;
    }
    const episodes: MxEpisode[] = [];
    for (const e of t.episodes ?? []) if (await plays(e)) episodes.push(e);
    if (episodes.length) kept.push({ ...t, episodes, offlineSince: t.offlineSince ?? since });
  }
  return kept;
}

// ---------------------------------------------------------------- CLI

async function main() {
  try { process.loadEnvFile(".env"); } catch { /* no .env: rely on the environment */ }
  // MX's API blocks GitHub's runners: MUFT_MX_PROXY routes just that host through a proxy.
  const http = createHttp({ hostPauseMs: HOST_PAUSE_MS, fetchFor: mxProxyFetch(process.env.MUFT_MX_PROXY) });
  const userId = randomUUID();
  const mx = createMxApi(http, userId);
  const tmdb = createTmdb(http, process.env.TMDB_API_KEY);
  const limit = process.env.MUFT_LIMIT ? Number(process.env.MUFT_LIMIT) : undefined;
  const previousUrl = process.env.MUFT_SITE_URL?.replace(/\/$/, "");
  const log = (msg: string) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${msg}`);
  log(`MX API: ${proxyLabel(process.env.MUFT_MX_PROXY)}`);
  // MUFT_OFFLINE=1: reuse data/scrape-cache.json and make no MX API calls (e.g. to re-run matching
  // after editing data/verified.json while MX is rate-limiting this IP). Stream health checks still run.
  const offline = process.env.MUFT_OFFLINE === "1";
  if (offline) log("offline: reusing the cached scrape, no MX API calls");

  const result = await runBuild(
    {
      publicDir: resolve("public"), reportsDir: resolve("reports"), siteDir: resolve("site"),
      mappingFile: resolve("data/mapping.json"), overridesFile: resolve("overrides.json"),
      catalogFile: resolve("data/catalog.json"),
      episodesFile: resolve("data/episodes.json"),
      attemptsFile: resolve("data/attempts.json"),
      verifiedFile: resolve("data/verified.json"),
    },
    {
      scrape: offline ? async (cache) => cache : (cache) => scrapeCatalog({ http, userId, log }, { limit, cache }),
      justWatch: () => fetchJustWatchMx(http),
      seoResolve: offline ? async () => null : (p) => mx.seoResolve(p),
      imdbSuggest: (q) => imdbSuggest(http, q),
      tmdb,
      fetchPrevious: async () => {
        if (!previousUrl) return null;
        try {
          return {
            status: await http.getJson(`${previousUrl}/status.json`),
            streamIndex: await http.getJson(`${previousUrl}/streams-index.json`),
          };
        } catch (e) {
          log(`no previous build found at ${previousUrl} (${(e as Error).message})`);
          return null;
        }
      },
      head: (u) => http.head(u),
      publicUrl: publicUrlFromEnv(process.env),
      // A MUFT_LIMIT test scrape leaves most titles out: don't treat them as offline.
      keepOffline: limit === undefined,
      now: () => new Date(),
      log,
    },
  );
  console.log(JSON.stringify(result.coverage, null, 1));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(`Build failed: ${(e as Error).message}`);
    process.exit(1);
  });
}
