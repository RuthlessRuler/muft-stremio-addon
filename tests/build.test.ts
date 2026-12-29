import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { runBuild, type BuildDeps, type BuildPaths } from "../src/build.js";
import { publicUrlFromEnv, renderFromData } from "../src/render.js";
import { readdirSync, statSync } from "node:fs";
import type { Candidate, MxEpisode, MxTitle } from "../src/types.js";
import { inRefreshBucket } from "../src/mx/scrape.js";

const video = (mxId: string) => ({ mxId, hls: `video/${mxId}/1/hls/h264_high.m3u8`, drm: false, maxHeight: 1080, subtitleLangs: [] });
const movie = (mxId: string, title: string): MxTitle => ({
  mxId, kind: "movie", title, year: 2023, runtimeSec: 9000, languages: ["Hindi"], directors: ["Dir"], actors: ["A B", "C D"],
  publisher: null, webUrl: "", video: video(mxId),
});
const ep = (mxId: string, season: number, episode: number): MxEpisode => ({ ...video(mxId), season, episode });
const series = (mxId: string, title: string, episodes: MxEpisode[]): MxTitle => ({
  mxId, kind: "series", title, year: 2022, runtimeSec: null, languages: ["Hindi"], directors: ["Dir"], actors: ["A B", "C D"],
  publisher: null, webUrl: "", episodes,
});
const cand = (o: Partial<Candidate>): Candidate => ({
  tmdbId: 1, kind: "movie", title: "", altTitles: [], year: 2023, runtimeSec: null, directors: ["Dir"], cast: ["A B", "C D"], imdbId: null, ...o,
});

let root: string;
let paths: BuildPaths;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "muft-build-"));
  mkdirSync(join(root, "site"));
  writeFileSync(join(root, "site", "index.html"), "page");
  paths = {
    publicDir: join(root, "public"), reportsDir: join(root, "reports"), siteDir: join(root, "site"),
    mappingFile: join(root, "data", "mapping.json"), overridesFile: join(root, "overrides.json"),
    catalogFile: join(root, "data", "catalog.json"),
    episodesFile: join(root, "data", "episodes.json"),
    attemptsFile: join(root, "data", "attempts.json"),
    verifiedFile: join(root, "data", "verified.json"),
  };
});

function deps(o: Partial<BuildDeps> = {}): BuildDeps {
  const candidates = [
    cand({ tmdbId: 10, title: "Film One", imdbId: "tt10" }),
    cand({ tmdbId: 20, kind: "series", title: "Show Two", year: 2022, imdbId: "tt20" }),
    cand({ tmdbId: 30, kind: "series", title: "Odd Show", year: 2022, imdbId: "tt30" }),
  ];
  return {
    scrape: async () => [
      movie("m1", "Film One"),
      series("s2", "Show Two", [ep("e1", 1, 1), ep("e2", 1, 2)]),
      series("s3", "Odd Show", [ep("o1", 1, 1), ep("o2", 1, 2), ep("o3", 1, 3)]),
    ],
    justWatch: async () => [],
    seoResolve: async () => null,
    imdbSuggest: async () => [],
    tmdb: {
      candidate: async (kind, id) => candidates.find((c) => c.kind === kind && c.tmdbId === id)!,
      search: async (_k, q) => ({ "Film One": [10], "Show Two": [20], "Odd Show": [30] } as Record<string, number[]>)[q] ?? [],
      findByImdb: async () => null,
      personCredits: async () => [],
      seasons: async (id) => (id === 20 ? [{ season: 1, episodeCount: 2 }] : [{ season: 1, episodeCount: 2 }, { season: 2, episodeCount: 2 }]),
    },
    fetchPrevious: async () => null,
    head: async () => 200,
    now: () => new Date("2026-11-30T00:35:00Z"),
    log: () => {},
    ...o,
  };
}

describe("runBuild", () => {
  it("publishes the addon, site data and reports, and saves the mapping", async () => {
    const r = await runBuild(paths, deps());
    expect(existsSync(join(paths.publicDir, "manifest.json"))).toBe(true);
    expect(existsSync(join(paths.publicDir, "stream/movie/tt10.json"))).toBe(true);
    expect(existsSync(join(paths.publicDir, "stream/series/tt20:1:2.json"))).toBe(true);
    expect(JSON.parse(readFileSync(join(paths.publicDir, "status.json"), "utf8"))).toMatchObject({ films: 1, series: 2, ready: 2 });
    expect(JSON.parse(readFileSync(paths.mappingFile, "utf8"))).toHaveLength(3);
    const review = JSON.parse(readFileSync(join(paths.reportsDir, "review.json"), "utf8"));
    expect(review).toEqual([expect.objectContaining({ mxId: "s3", reason: "episodes: MX 1:3 vs TMDB 1:2, 2:2" })]);
    expect(r.coverage).toMatchObject({ mxTitles: 3, mapped: 3, published: 2, review: 1 });
  });

  it("clears files left over from an earlier build", async () => {
    mkdirSync(join(paths.publicDir, "stream/movie"), { recursive: true });
    writeFileSync(join(paths.publicDir, "stream/movie/tt999.json"), "{}");
    await runBuild(paths, deps());
    expect(existsSync(join(paths.publicDir, "stream/movie/tt999.json"))).toBe(false);
  });

  it("refuses to publish when the catalog shrinks by more than 20%", async () => {
    const previous = { status: { films: 3, series: 2, ready: 5 }, streamIndex: {} };
    await expect(runBuild(paths, deps({ fetchPrevious: async () => previous }))).rejects.toThrow(/shrank/);
    expect(existsSync(paths.mappingFile)).toBe(false);
  });

  it("allows a catalog within 20% of the previous one", async () => {
    const previous = { status: { films: 1, series: 2, ready: 2 }, streamIndex: {} };
    await expect(runBuild(paths, deps({ fetchPrevious: async () => previous }))).resolves.toBeTruthy();
  });

  it("fails when more than 10% of sampled streams do not return 200", async () => {
    await expect(runBuild(paths, deps({ head: async () => 403 }))).rejects.toThrow(/health check/i);
    expect(existsSync(paths.mappingFile)).toBe(false);
  });

  it("checks every stream whose path changed since the previous build", async () => {
    const checked: string[] = [];
    const previous = { status: { films: 1, series: 2, ready: 2 }, streamIndex: { "stream/movie/tt10.json": ["video/old/1/hls/h264_high.m3u8"] } };
    await runBuild(paths, deps({ fetchPrevious: async () => previous, head: async (u) => { checked.push(u); return 200; }, random: () => 0.99 }));
    expect(checked).toContain("https://d3sgzbosmwirao.cloudfront.net/video/m1/1/hls/h264_high.m3u8");
  });

  it("passes the previous scrape to the scraper and saves the new one even if a later check fails", async () => {
    const seen: unknown[] = [];
    const d = deps();
    const scrape = d.scrape;
    d.scrape = async (cache) => { seen.push(cache); return scrape([]); };
    await runBuild(paths, d);
    expect(seen[0]).toEqual([]);
    const saved = readFileSync(paths.catalogFile, "utf8").trim().split("\n").length;
    expect(saved).toBe(3 + 2); // "[", one title per line, "]"
    const savedTitles = JSON.parse(readFileSync(paths.catalogFile, "utf8"));
    expect(savedTitles.map((t: { mxId: string }) => t.mxId)).toEqual(["m1", "s2", "s3"]);

    await expect(runBuild(paths, { ...d, head: async () => 500 })).rejects.toThrow(/health check/i);
    expect((seen[1] as unknown[]).length).toBe(3);
    expect(existsSync(paths.catalogFile)).toBe(true);
  });

  it("remembers titles that failed to match and skips them on the next run", async () => {
    const now = new Date("2026-11-30T00:35:00Z");
    const id = ["n1", "n2", "n3", "n4", "n5", "n6", "n7", "n8"].find((x) => !inRefreshBucket(x, now))!;
    const d = deps();
    const base = d.scrape;
    d.scrape = async (c) => [...(await base(c)), movie(id, "Nowhere Film")];
    await runBuild(paths, d);
    const saved = JSON.parse(readFileSync(paths.attemptsFile, "utf8"));
    expect(saved).toEqual([expect.objectContaining({ mxId: id, reason: "no-match", mxTitle: "Nowhere Film" })]);

    const queries: string[] = [];
    const search = d.tmdb.search;
    d.tmdb.search = async (k, q, y) => { queries.push(q); return search(k, q, y); };
    await runBuild(paths, d);
    expect(queries).not.toContain("Nowhere Film");
    const review = JSON.parse(readFileSync(join(paths.reportsDir, "review.json"), "utf8"));
    expect(review.map((r: { mxId: string }) => r.mxId)).toContain(id);
  });

  it("publishes titles from the verified list even when the rules would not match them", async () => {
    mkdirSync(join(root, "data"), { recursive: true });
    writeFileSync(paths.verifiedFile, JSON.stringify([
      { mxId: "nv", mxTitle: "Renamed Dub", kind: "movie", tmdbId: 10, verdict: "same", evidence: "Wikipedia", url: null, checkedAt: "2026-11-30" },
    ]));
    const d = deps();
    const base = d.scrape;
    d.scrape = async (c) => [...(await base(c)), movie("nv", "Renamed Dub")];
    const r = await runBuild(paths, d);
    const mapping = JSON.parse(readFileSync(paths.mappingFile, "utf8"));
    expect(mapping.find((m: { mxId: string }) => m.mxId === "nv")).toMatchObject({ tmdbId: 10, evidence: "verified-external" });
    expect(r.coverage.byEvidence).toMatchObject({ verifiedExternal: 1 });
  });

  it("leaves short clips out of matching and the site, and counts them", async () => {
    const d = deps();
    const base = d.scrape;
    const searched: string[] = [];
    const search = d.tmdb.search;
    d.tmdb.search = async (k, q, y) => { searched.push(q); return search(k, q, y); };
    d.scrape = async (c) => [...(await base(c)), { ...movie("clip", "Meet The Contestant: Shiva"), runtimeSec: 180 }];
    const r = await runBuild(paths, d);
    expect(searched).not.toContain("Meet The Contestant: Shiva");
    const catalog = JSON.parse(readFileSync(join(paths.publicDir, "catalog.json"), "utf8")).items;
    expect(catalog.map((row: unknown[]) => row[0])).not.toContain("Meet The Contestant: Shiva");
    expect(r.coverage).toMatchObject({ clips: 1 });
  });

  it("sends a re-cut series to review when its episodes are much longer than TMDB's", async () => {
    const d = deps();
    const base = d.scrape;
    const recut = series("tq", "Recut Show", [1, 2, 3, 4].map((e) => ({ ...ep(`r${e}`, 1, e), durationSec: 43 * 60 })));
    d.scrape = async (c) => [...(await base(c)), recut];
    const candidate = d.tmdb.candidate;
    d.tmdb.candidate = async (k, id) => (id === 40 ? cand({ tmdbId: 40, kind: "series", title: "Recut Show", year: 2022, runtimeSec: 19 * 60, imdbId: "tt40" }) : candidate(k, id));
    const search = d.tmdb.search;
    d.tmdb.search = async (k, q, y) => (q === "Recut Show" ? [40] : search(k, q, y));
    const seasons = d.tmdb.seasons;
    d.tmdb.seasons = async (id) => (id === 40 ? [{ season: 1, episodeCount: 6 }] : seasons(id));
    await runBuild(paths, d);
    const review = JSON.parse(readFileSync(join(paths.reportsDir, "review.json"), "utf8"));
    expect(review).toContainEqual(expect.objectContaining({ mxId: "tq", reason: expect.stringMatching(/episodes: .*43 min.*19 min/) }));
    expect(existsSync(join(paths.publicDir, "stream/series/tt40:1:1.json"))).toBe(false);
  });

  it("publishes the seasons that line up and reports the ones it left out", async () => {
    const d = deps();
    // "Odd Show" has MX S1:3 vs TMDB S1:2, S2:2 — make MX S1 match exactly and add an extra MX S2.
    const base = d.scrape;
    d.scrape = async (c) => (await base(c)).map((t) =>
      t.mxId === "s3" ? { ...t, episodes: [ep("o1", 1, 1), ep("o2", 1, 2), ep("o3", 2, 1), ep("o4", 2, 2), ep("o5", 2, 3)] } : t);
    const r = await runBuild(paths, d);
    expect(existsSync(join(paths.publicDir, "stream/series/tt30:1:2.json"))).toBe(true);
    expect(existsSync(join(paths.publicDir, "stream/series/tt30:2:1.json"))).toBe(false);
    const partial = JSON.parse(readFileSync(join(paths.reportsDir, "partial.json"), "utf8"));
    expect(partial).toEqual([{ mxId: "s3", title: "Odd Show", skipped: "S2 (MX 3 vs TMDB 2)" }]);
    expect(r.coverage).toMatchObject({ partialSeries: 1 });
  });

  it("reuses the saved mapping on the next run without new lookups", async () => {
    await runBuild(paths, deps());
    let lookups = 0;
    const d = deps();
    d.tmdb.search = async () => { lookups++; return []; };
    await runBuild(paths, d);
    expect(lookups).toBe(0);
  });

  describe("committed data and offline render", () => {
    const tree = (dir: string): Record<string, string> => Object.fromEntries(
      readdirSync(dir, { recursive: true }).map(String).filter((f) => statSync(join(dir, f)).isFile()).map((f) => [f, readFileSync(join(dir, f), "utf8")]),
    );

    it("saves each series' episode numbering next to the mapping", async () => {
      await runBuild(paths, deps());
      const saved = JSON.parse(readFileSync(paths.episodesFile, "utf8"));
      expect(saved.builtAt).toBe("2026-11-30T00:35:00.000Z");
      expect(saved.shows.s2).toEqual({ "1:1": "e1", "1:2": "e2" });
    });

    it("re-creates public/ from data/ alone, without any network", async () => {
      await runBuild(paths, deps());
      const built = tree(paths.publicDir);
      rmSync(paths.publicDir, { recursive: true });
      const r = renderFromData(paths);
      expect(tree(paths.publicDir)).toEqual(built);
      expect(r.addon.files).toBeGreaterThan(0);
    });

    it("stamps the manifest version with the render time (each deploy) while the page keeps the data's time", async () => {
      await runBuild(paths, deps());
      renderFromData(paths, undefined, new Date("2026-12-07T19:45:00Z"));
      const read = (f: string) => JSON.parse(readFileSync(join(paths.publicDir, f), "utf8"));
      expect(read("manifest.json").version).toBe("1.20261207.1945");
      expect(read("status.json").updated).toBe("2026-11-30T00:35:00.000Z");
    });

    it("saves no episode numbering when the health check fails", async () => {
      await expect(runBuild(paths, deps({ head: async () => 500 }))).rejects.toThrow(/health check/i);
      expect(existsSync(paths.episodesFile)).toBe(false);
    });
  });

  describe("titles MX takes offline", () => {
    const listed = [series("s2", "Show Two", [ep("e1", 1, 1), ep("e2", 1, 2)]), series("s3", "Odd Show", [ep("o1", 1, 1), ep("o2", 1, 2), ep("o3", 1, 3)])];
    const saveCache = (titles: MxTitle[]) => {
      mkdirSync(join(root, "data"), { recursive: true });
      writeFileSync(paths.catalogFile, JSON.stringify(titles));
    };
    const catalog = (): MxTitle[] => JSON.parse(readFileSync(paths.catalogFile, "utf8"));

    it("keeps a title MX no longer lists while its stream plays, and marks the day it went offline", async () => {
      saveCache([movie("m1", "Film One"), ...listed]);
      const r = await runBuild(paths, deps({ scrape: async () => listed }));
      expect(existsSync(join(paths.publicDir, "stream/movie/tt10.json"))).toBe(true);
      expect(catalog().find((t) => t.mxId === "m1")?.offlineSince).toBe("2026-11-30");
      expect(r.coverage.offlineKept).toBe(1);
    });

    it("keeps the first offline date across builds", async () => {
      saveCache([{ ...movie("m1", "Film One"), offlineSince: "2026-10-01" }, ...listed]);
      await runBuild(paths, deps({ scrape: async () => listed }));
      expect(catalog().find((t) => t.mxId === "m1")?.offlineSince).toBe("2026-10-01");
    });

    it("drops it once the CDN stops serving it, and keeps only the episodes that still play", async () => {
      saveCache([movie("m1", "Film One"), ...listed]);
      const head = async (url: string) => (url.includes("/m1/") || url.includes("/o2/") ? 404 : 200);
      await runBuild(paths, deps({ scrape: async () => [listed[0]], head }));
      expect(catalog().map((t) => t.mxId).sort()).toEqual(["s2", "s3"]);
      expect(catalog().find((t) => t.mxId === "s3")?.episodes?.map((e) => e.mxId)).toEqual(["o1", "o3"]);
    });

    it("clears the mark when MX lists the title again", async () => {
      saveCache([{ ...movie("m1", "Film One"), offlineSince: "2026-10-01" }, ...listed]);
      await runBuild(paths, deps({ scrape: async (cache) => cache }));
      expect(catalog().find((t) => t.mxId === "m1")?.offlineSince).toBeUndefined();
    });

    it("keeps nothing back for a partial (MUFT_LIMIT) scrape", async () => {
      saveCache([movie("m1", "Film One"), ...listed]);
      await runBuild(paths, deps({ scrape: async () => listed, keepOffline: false }));
      expect(catalog().map((t) => t.mxId)).not.toContain("m1");
    });

    it("still refuses a scrape that shrank sharply, before adding offline titles back", async () => {
      saveCache([movie("m1", "Film One"), ...listed]);
      const previous = { status: { films: 1, series: 2, ready: 3 }, streamIndex: {} };
      await expect(runBuild(paths, deps({ scrape: async () => [listed[0]], fetchPrevious: async () => previous }))).rejects.toThrow(/shrank/);
    });
  });

  describe("public address", () => {
    it("uses MUFT_PUBLIC_URL without a trailing slash, else none (local preview)", () => {
      expect(publicUrlFromEnv({ MUFT_PUBLIC_URL: "https://user.github.io/muft/" })).toBe("https://user.github.io/muft");
      expect(publicUrlFromEnv({ MUFT_PUBLIC_URL: "" })).toBeUndefined();
      expect(publicUrlFromEnv({})).toBeUndefined();
    });
  });
});
