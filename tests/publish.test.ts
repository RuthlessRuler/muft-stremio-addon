import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { writeAddon } from "../src/publish/addon.js";
import { writeSite } from "../src/publish/site.js";
import { diffStreamIndex, writeReports } from "../src/publish/reports.js";
import type { EpisodeMap, MxEpisode, MxTitle, TitleMapping } from "../src/types.js";
import { CDN_BASE } from "../src/config.js";
import { parseMaster } from "../src/hls.js";
import { fixture } from "./helpers/fakeHttp.js";

const PARTS = parseMaster(fixture("hls/master.m3u8")).playlist!;
const SITE = "https://muft.example";

const BUILD_TIME = new Date("2026-11-30T00:35:00Z");

const video = (mxId: string, o: Partial<MxEpisode> = {}) => ({
  mxId, hls: `video/${mxId}/1/hls/h264_high.m3u8`, drm: false, maxHeight: 1080, subtitleLangs: ["en"], playlist: PARTS, ...o,
});
const movie = (mxId: string, title: string, languages: string[], o: Partial<MxTitle> = {}): MxTitle => ({
  mxId, kind: "movie", title, year: 2024, runtimeSec: 9000, languages, directors: [], actors: [],
  publisher: null, webUrl: "", video: video(mxId), ...o,
});
const map = (mxId: string, tmdbId: number, imdbId: string | null, kind: "movie" | "series" = "movie"): TitleMapping => ({
  mxId, kind, tmdbId, imdbId, evidence: "justwatch-link", year: 2024, mxTitle: "", mxYear: 2024,
});

const ep = (mxId: string, season: number, episode: number, o: Partial<MxEpisode> = {}): MxEpisode => ({ ...video(mxId, o), season, episode });
const show = (mxId: string, episodes: MxEpisode[]): MxTitle => ({
  mxId, kind: "series", title: "Campus Diaries", year: 2022, runtimeSec: null, languages: ["Hindi"],
  directors: [], actors: [], publisher: null, webUrl: "", episodes,
});

let out: string;
const read = (p: string) => JSON.parse(readFileSync(join(out, p), "utf8"));
const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? walk(join(dir, f)).map((x) => `${f}/${x}`) : [f]));

beforeEach(() => { out = mkdtempSync(join(tmpdir(), "muft-")); });

describe("writeAddon", () => {
  const captain = [
    movie("cm", "Captain Miller", ["Tamil", "Telugu", "Kannada", "Malayalam"]),
    movie("cmh", "Captain Miller (Hindi)", ["Hindi"], { video: video("cmh", { subtitleLangs: [] }) }),
  ];
  const captainMaps = [map("cmh", 3, "tt15005408"), map("cm", 3, "tt15005408")];

  it("writes a manifest with the Stremio fields and a semver version", () => {
    writeAddon(out, { titles: [], mappings: [], episodeMaps: new Map(), buildTime: BUILD_TIME });
    const m = read("manifest.json");
    expect(m).toMatchObject({
      id: "community.muft", name: "Muft", resources: ["catalog", "stream"], types: ["movie", "series"],
      idPrefixes: ["tt", "tmdb:"],
      catalogs: [
        { type: "movie", id: "muft-movies", name: "MX Player films", extra: [{ name: "skip" }] },
        { type: "series", id: "muft-series", name: "MX Player series", extra: [{ name: "skip" }] },
      ],
    });
    expect(m.version).toBe("1.20261130.35");
  });

  it("points the manifest logo at the site's logo.png, by full address (listing sites fetch it)", () => {
    writeAddon(out, { titles: [], mappings: [], episodeMaps: new Map(), buildTime: BUILD_TIME, publicUrl: SITE });
    expect(read("manifest.json").logo).toBe(`${SITE}/logo.png`);
    expect(read("manifest.json").behaviorHints).toEqual({ configurable: true, configurationRequired: false });
  });

  it("carries the stremio-addons.net ownership claim", () => {
    writeAddon(out, { titles: [], mappings: [], episodeMaps: new Map(), buildTime: BUILD_TIME, publicUrl: SITE });
    expect(read("manifest.json").stremioAddonsConfig).toEqual({
      issuer: "https://stremio-addons.net",
      signature: expect.stringMatching(/^eyJhbGciOiJkaXIiLCJlbmMiOiJBMTI4Q0JDLUhTMjU2In0\.\./),
    });
    expect(existsSync(new URL("../site/logo.png", import.meta.url))).toBe(true);
  });

  it("writes both tt and tmdb paths for a mapped movie, one fixed-quality stream per quality", () => {
    writeAddon(out, { titles: captain, mappings: captainMaps, episodeMaps: new Map(), buildTime: BUILD_TIME, publicUrl: SITE });
    const byImdb = read("stream/movie/tt15005408.json");
    expect(read("stream/movie/tmdb:3.json")).toEqual(byImdb);
    expect(byImdb.streams.slice(0, 3)).toEqual([1080, 720, 480].map((h) => ({
      name: `MX Player\n${h}p`,
      description: "Tamil, Telugu, Kannada, Malayalam\nEnglish subtitles",
      url: `${SITE}/q/cm/1/${h}.m3u8`,
      behaviorHints: { bingeGroup: `muft-tamiltelugukannadamalayalam-${h}p` },
    })));
  });

  it("writes each quality as a playlist with only that quality and all of MX's tracks", () => {
    writeAddon(out, { titles: captain, mappings: captainMaps, episodeMaps: new Map(), buildTime: BUILD_TIME, publicUrl: SITE });
    const text = readFileSync(join(out, "q/cm/1/720.m3u8"), "utf8");
    expect(text.match(/#EXT-X-STREAM-INF/g)).toHaveLength(1);
    expect(text).toContain(`${CDN_BASE}video/cm/1/hls/h264_720_high_3000k.m3u8`);
    expect(text).toContain(`URI="${CDN_BASE}video/cm/1/hls/audio_128000_0_96.m3u8"`);
  });

  it("language versions are grouped, more languages first, each with its qualities", () => {
    writeAddon(out, { titles: captain, mappings: captainMaps, episodeMaps: new Map(), buildTime: BUILD_TIME, publicUrl: SITE });
    const { streams } = read("stream/movie/tt15005408.json");
    expect(streams.map((s: any) => `${s.description.split("\n")[0]} ${s.name.split("\n")[1]}`)).toEqual([
      "Tamil, Telugu, Kannada, Malayalam 1080p", "Tamil, Telugu, Kannada, Malayalam 720p", "Tamil, Telugu, Kannada, Malayalam 480p",
      "Hindi 1080p", "Hindi 720p", "Hindi 480p",
    ]);
  });

  it("offers only the qualities a video has", () => {
    const parts = { ...PARTS, qualities: PARTS.qualities.filter((q) => q.height === 480) };
    const t = movie("x", "X", ["Hindi"], { video: video("x", { playlist: parts }) });
    writeAddon(out, { titles: [t], mappings: [map("x", 9, "tt9")], episodeMaps: new Map(), buildTime: BUILD_TIME, publicUrl: SITE });
    expect(read("stream/movie/tt9.json").streams.map((s: any) => s.name)).toEqual(["MX Player\n480p"]);
    expect(existsSync(join(out, "q/x/1/1080.m3u8"))).toBe(false);
  });

  it("falls back to MX's own adaptive playlist when a video's qualities are unknown", () => {
    const t = movie("x", "X", ["Hindi"], { video: video("x", { playlist: undefined }) });
    writeAddon(out, { titles: [t], mappings: [map("x", 9, "tt9")], episodeMaps: new Map(), buildTime: BUILD_TIME, publicUrl: SITE });
    expect(read("stream/movie/tt9.json").streams).toEqual([expect.objectContaining({
      name: "MX Player\nAuto", url: `${CDN_BASE}video/x/1/hls/h264_high.m3u8`,
    })]);
  });

  it("writes the tmdb path only when imdb is missing", () => {
    const t = movie("x", "X", ["Hindi"]);
    const r = writeAddon(out, { titles: [t], mappings: [map("x", 9, null)], episodeMaps: new Map(), buildTime: BUILD_TIME });
    expect(existsSync(join(out, "stream/movie/tmdb:9.json"))).toBe(true);
    expect(walk(join(out, "stream/movie")).filter((f) => f.startsWith("tt"))).toEqual([]);
    expect(r.publishedMxIds.has("x")).toBe(true);
  });

  it("never writes DRM variants", () => {
    const t = movie("d", "Singham Again", ["Hindi"], { video: video("d", { drm: true }) });
    const r = writeAddon(out, { titles: [t], mappings: [map("d", 5, "tt5")], episodeMaps: new Map(), buildTime: BUILD_TIME });
    expect(existsSync(join(out, "stream/movie/tt5.json"))).toBe(false);
    expect(r.publishedMxIds.has("d")).toBe(false);
  });

  it("writes episodes under TMDB numbering and skips unmapped and DRM episodes", () => {
    const episodes = [ep("e1", 1, 1), ep("e2", 1, 2, { drm: true }), ep("e3", 2, 1)];
    const em: EpisodeMap = new Map([["1:1", episodes[0]], ["1:2", episodes[1]], ["2:1", episodes[2]]]);
    writeAddon(out, { titles: [show("cd", episodes)], mappings: [map("cd", 155056, "tt15295490", "series")], episodeMaps: new Map([["cd", em]]), buildTime: BUILD_TIME });
    expect(read("stream/series/tt15295490:2:1.json").streams[0].url).toMatch(/\/q\/e3\/1\/1080\.m3u8$/);
    expect(read("stream/series/tmdb:155056:1:1.json").streams).toHaveLength(3);
    expect(existsSync(join(out, "stream/series/tt15295490:1:2.json"))).toBe(false);
    expect(existsSync(join(out, "stream/series/tt15295490:3:1.json"))).toBe(false);
  });

  it("omits shows whose episodes are all DRM", () => {
    const episodes = [ep("e1", 1, 1, { drm: true })];
    const r = writeAddon(out, { titles: [show("di", episodes)], mappings: [map("di", 7, "tt7", "series")], episodeMaps: new Map([["di", new Map([["1:1", episodes[0]]])]]), buildTime: BUILD_TIME });
    expect(existsSync(join(out, "stream/series"))).toBe(false);
    expect(r.publishedMxIds.has("di")).toBe(false);
  });

  it("names stream files exactly as Stremio requests them, so a static host needs no rewrites", () => {
    const episodes = [ep("e1", 1, 1)];
    writeAddon(out, { titles: [...captain, show("cd", episodes)], mappings: [...captainMaps, map("cd", 155056, "tt15295490", "series")], episodeMaps: new Map([["cd", new Map([["1:1", episodes[0]]])]]), buildTime: BUILD_TIME });
    expect(walk(join(out, "stream")).sort()).toEqual([
      "movie/tmdb:3.json", "movie/tt15005408.json", "series/tmdb:155056:1:1.json", "series/tt15295490:1:1.json",
    ]);
  });

  it("indexes each published path with its HLS paths, and writes the index for the next build", () => {
    const r = writeAddon(out, { titles: captain, mappings: captainMaps, episodeMaps: new Map(), buildTime: BUILD_TIME });
    expect(r.streamIndex["stream/movie/tt15005408.json"]).toEqual(["video/cm/1/hls/h264_high.m3u8", "video/cmh/1/hls/h264_high.m3u8"]);
    expect(read("streams-index.json")).toEqual(r.streamIndex);
  });
});

describe("catalogs", () => {
  const year = (y: number) => ({ year: y });
  it("lists each published title once, newest first: IMDb ids with posters, TMDB-only titles as tmdb: ids", () => {
    const titles = [
      movie("old", "Old Film", ["Hindi"]),
      movie("new", "New Film", ["Hindi"]),
      movie("newh", "New Film (Hindi)", ["Hindi"]),        // language version of the same film
      movie("tmdbonly", "No Imdb", ["Hindi"]),               // no IMDb id: a TMDB meta addon shows its page
      movie("drm", "Drm", ["Hindi"], { video: video("drm", { drm: true }) }), // not published
      show("cd", [ep("e1", 1, 1)]),
    ];
    const mappings = [
      { ...map("old", 1, "tt1"), ...year(2001) }, { ...map("new", 2, "tt2"), ...year(2024) }, { ...map("newh", 2, "tt2"), ...year(2024) },
      { ...map("tmdbonly", 3, null), ...year(2020) }, { ...map("drm", 4, "tt4"), ...year(2023) },
      { ...map("cd", 155056, "tt15295490", "series"), ...year(2022) },
    ];
    writeAddon(out, { titles, mappings, episodeMaps: new Map([["cd", new Map([["1:1", (titles[5].episodes as MxEpisode[])[0]]])]]), buildTime: BUILD_TIME, publicUrl: SITE });
    expect(read("catalog/movie/muft-movies.json").metas).toEqual([
      { id: "tt2", type: "movie", name: "New Film", releaseInfo: "2024", poster: "https://images.metahub.space/poster/medium/tt2/img", posterShape: "poster" },
      { id: "tmdb:3", type: "movie", name: "No Imdb", releaseInfo: "2020", posterShape: "poster" },
      { id: "tt1", type: "movie", name: "Old Film", releaseInfo: "2001", poster: "https://images.metahub.space/poster/medium/tt1/img", posterShape: "poster" },
    ]);
    expect(read("catalog/series/muft-series.json").metas.map((m: any) => [m.id, m.type, m.name])).toEqual([["tt15295490", "series", "Campus Diaries"]]);
  });

  it("pages by 100 under skip=N files, and writes an empty first page for an empty catalog", () => {
    const titles = Array.from({ length: 230 }, (_, i) => movie(`m${i}`, `Film ${i}`, ["Hindi"]));
    const mappings = titles.map((t, i) => ({ ...map(t.mxId, i + 1, `tt${1000 + i}`), year: 2000 + (i % 20) }));
    writeAddon(out, { titles, mappings, episodeMaps: new Map(), buildTime: BUILD_TIME, publicUrl: SITE });
    expect(read("catalog/movie/muft-movies.json").metas).toHaveLength(100);
    expect(read("catalog/movie/muft-movies/skip=100.json").metas).toHaveLength(100);
    expect(read("catalog/movie/muft-movies/skip=200.json").metas).toHaveLength(30);
    expect(existsSync(join(out, "catalog/movie/muft-movies/skip=300.json"))).toBe(false);
    expect(read("catalog/series/muft-series.json")).toEqual({ metas: [] });
  });
});

describe("writeSite", () => {
  it("copies the site and writes real status and catalog data", () => {
    const site = mkdtempSync(join(tmpdir(), "site-"));
    writeFileSync(join(site, "index.html"), "<h1>hi</h1>");
    writeFileSync(join(site, "catalog.json"), "stale");
    mkdirSync(join(site, "img"));
    writeFileSync(join(site, "img", "a.svg"), "<svg/>");

    const titles = [
      movie("v", "Varisu", ["Tamil"], { year: 2022 }),
      movie("u", "Unmatched", ["Hindi"]),
      movie("d", "Drm Only", ["Hindi"], { video: video("d", { drm: true }) }),
      show("cd", [ep("e1", 1, 1)]),
    ];
    const r = writeSite(out, site, {
      titles,
      mappings: [map("v", 905558, "tt11998558"), map("cd", 155056, "tt15295490", "series")],
      publishedMxIds: new Set(["v", "cd"]),
      buildTime: BUILD_TIME,
    });

    expect(readFileSync(join(out, "index.html"), "utf8")).toBe("<h1>hi</h1>");
    expect(existsSync(join(out, "img/a.svg"))).toBe(true);
    expect(r).toEqual({ films: 2, series: 1, ready: 2 });
    // films/series count everything on MX (the build's shrink guard compares them); readyFilms and
    // readySeries are what the page headlines, so its big numbers match what plays in Stremio.
    expect(read("status.json")).toEqual({ updated: "2026-11-30T00:35:00.000Z", films: 2, series: 1, ready: 2, readyFilms: 1, readySeries: 1 });
    const { v, items } = read("catalog.json");
    expect(v).toBe(2);
    expect(items).toEqual([
      ["Campus Diaries", 2024, "s", "Hindi", "tt15295490", 155056, 1],
      ["Unmatched", 2024, "m", "Hindi", null, null, 0],
      ["Varisu", 2024, "m", "Tamil", "tt11998558", 905558, 1],
    ]);
  });
});

describe("reports", () => {
  it("stream-changes lists added, removed and changed paths", () => {
    expect(diffStreamIndex({ a: ["x"], b: ["y"], c: ["z"] }, { a: ["x"], b: ["y2"], d: ["w"] })).toEqual({
      added: ["d"], removed: ["c"], changed: ["b"],
    });
    expect(diffStreamIndex(null, { a: ["x"] })).toEqual({ added: ["a"], removed: [], changed: [] });
  });

  it("writes review, coverage and stream-changes files", () => {
    writeReports(out, { review: [{ mxId: "m", title: "T", reason: "no-match", candidates: [] }], coverage: { mxTitles: 1 }, streamIndex: { a: ["x"] }, previousStreamIndex: null });
    expect(read("review.json")).toHaveLength(1);
    expect(read("coverage.json")).toEqual({ mxTitles: 1 });
    expect(read("stream-changes.json")).toEqual({ added: ["a"], removed: [], changed: [] });
  });
});
