import { describe, expect, it } from "vitest";
import { inRefreshBucket, scrapeCatalog } from "../src/mx/scrape.js";
import { fakeHttp, fixture, fixtureJson } from "./helpers/fakeHttp.js";

const S1 = "d87f88b3071b569d780e0339616c9343";
const S2 = "de7386ee6e088b2a790d9318a84b0650";
const EMPTY = { items: [], next: null };

function mxRouter(overrides: { movies?: unknown; detail?: (id: string) => unknown } = {}) {
  const s1p1 = fixtureJson("mx/episodes-s1-p1.json");
  const s1p2 = fixtureJson("mx/episodes-s1-p2.json");
  return (u: URL) => {
    const q = u.searchParams;
    if (u.host === "d3sgzbosmwirao.cloudfront.net") return fixture("hls/master.m3u8");
    switch (u.pathname) {
      case "/v1/web/detail/browseItem":
        if (q.get("pageNum") !== "0") return EMPTY;
        return q.get("type") === "1"
          ? overrides.movies ?? fixtureJson("mx/browse-movies.json")
          : fixtureJson("mx/browse-shows.json");
      case "/v1/web/detail/collection":
        return fixtureJson("mx/collection-campus.json");
      case "/v1/web/detail/tab/tvshowepisodes": {
        const finalId = q.get("finalId");
        if (q.get("id") === S1) {
          if (!finalId) return s1p1;
          if (s1p1.next.includes(finalId)) return s1p2;
          return fixtureJson("mx/episodes-s1-p3.json");
        }
        if (q.get("id") === S2) return finalId ? EMPTY : fixtureJson("mx/episodes-s2-p1.json");
        return undefined;
      }
      case "/v1/web/detail/video":
        return overrides.detail?.(q.get("id")!) ?? undefined;
    }
    return undefined;
  };
}

describe("scrapeCatalog", () => {
  it("builds a movie with video, directors, actors, runtime", async () => {
    const http = fakeHttp(mxRouter());
    const titles = await scrapeCatalog({ http, userId: "u" });
    const movie = titles.find((t) => t.title === "Section 375")!;
    expect(movie.kind).toBe("movie");
    expect(movie.year).toBe(2019);
    expect(movie.runtimeSec).toBeGreaterThan(3600);
    expect(movie.directors.length).toBeGreaterThan(0);
    expect(movie.actors.length).toBeGreaterThan(0);
    expect(movie.video).toMatchObject({ drm: false, maxHeight: 1080, subtitleLangs: ["en"] });
    expect(movie.video!.hls).toMatch(/^video\/.+\.m3u8$/);
  });

  it("uses third-party HLS URLs that live on the MX CDN, stored relative", async () => {
    const http = fakeHttp(mxRouter());
    const movie = (await scrapeCatalog({ http, userId: "u" })).find((t) => t.title === "Section 375")!;
    expect(movie.video!.hls).toBe("video/d237883f8d15bd33fb24bc4b64952b2381f2ebf0ff7681bea108c0ec0606f0cc/2/hls/h264_high.m3u8");
  });

  it("ignores third-party URLs on other hosts", async () => {
    const movies = fixtureJson("mx/browse-movies.json");
    movies.items[0].stream.thirdParty.hlsUrl = "https://other.example/x.m3u8";
    const http = fakeHttp(mxRouter({ movies }));
    const movie = (await scrapeCatalog({ http, userId: "u" })).find((t) => t.title === "Section 375")!;
    expect(movie.video).toBeUndefined();
  });

  it("follows season pagination until a page comes back empty", async () => {
    const http = fakeHttp(mxRouter());
    const titles = await scrapeCatalog({ http, userId: "u" });
    const show = titles.find((t) => t.title === "Campus Diaries")!;
    expect(show.kind).toBe("series");
    const eps = show.episodes!;
    expect(eps.filter((e) => e.season === 1).map((e) => e.episode)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    expect(eps.filter((e) => e.season === 2)).toHaveLength(10);
  });

  it("records each episode's length", async () => {
    const show = (await scrapeCatalog({ http: fakeHttp(mxRouter()), userId: "u" })).find((t) => t.title === "Campus Diaries")!;
    expect(show.episodes![0].durationSec).toBe(2311);
  });

  it("takes series credits from its episodes", async () => {
    const http = fakeHttp(mxRouter());
    const show = (await scrapeCatalog({ http, userId: "u" })).find((t) => t.title === "Campus Diaries")!;
    expect(show.directors).toContain("Prem Mistry");
    expect(show.actors).toContain("Harsh Beniwal");
    expect(show.year).toBe(2022);
  });

  it("falls back to the first episode's year when the show has none", async () => {
    const shows = fixtureJson("mx/browse-shows.json");
    shows.items[0].releaseDate = null;
    const router = mxRouter();
    const http = fakeHttp((u) => (u.pathname.endsWith("browseItem") && u.searchParams.get("type") === "2" && u.searchParams.get("pageNum") === "0" ? shows : router(u)));
    const show = (await scrapeCatalog({ http, userId: "u" })).find((t) => t.title === "Campus Diaries")!;
    expect(show.year).toBe(2022);
  });

  it("reads every video's own playlist: episodes of one show differ", async () => {
    const http = fakeHttp(mxRouter());
    const titles = await scrapeCatalog({ http, userId: "u" });
    const videos = titles.flatMap((t) => [t.video, ...(t.episodes ?? [])]).filter((v) => v && !v.drm);
    const cdnCalls = http.calls.filter((c) => c.includes("cloudfront.net"));
    expect(cdnCalls).toHaveLength(videos.length);
    const show = titles.find((t) => t.kind === "series")!;
    expect(show.episodes!.every((e) => e.maxHeight === 1080)).toBe(true);
    expect(show.episodes![0].playlist!.qualities.map((q) => q.height)).toEqual([1080, 720, 480]);
  });

  it("keeps DRM flags as given and skips their playlists", async () => {
    const movies = fixtureJson("mx/browse-movies.json");
    movies.items[1].stream.drmProtect = true;
    const http = fakeHttp(mxRouter({ movies }));
    const titles = await scrapeCatalog({ http, userId: "u" });
    const drm = titles.find((t) => t.mxId === movies.items[1].id)!;
    expect(drm.video!.drm).toBe(true);
    expect(drm.video!.maxHeight).toBeNull();
    const videos = titles.flatMap((t) => [t.video, ...(t.episodes ?? [])]).filter((v) => v && !v.drm);
    expect(http.calls.filter((c) => c.includes("cloudfront.net"))).toHaveLength(videos.length);
  });

  it("asks for movie details only when browse lacks credits", async () => {
    const movies = fixtureJson("mx/browse-movies.json");
    const full = movies.items[0].contributors;
    movies.items[0].contributors = null;
    const http = fakeHttp(mxRouter({ movies, detail: (id) => (id === movies.items[0].id ? { ...movies.items[0], contributors: full } : undefined) }));
    const titles = await scrapeCatalog({ http, userId: "u" });
    expect(http.calls.filter((c) => c.includes("/detail/video"))).toHaveLength(1);
    expect(titles.find((t) => t.mxId === movies.items[0].id)!.actors.length).toBeGreaterThan(0);
  });

  it("throws on error payloads, naming the endpoint", async () => {
    const http = fakeHttp(mxRouter({ movies: { error: "blocked" } }));
    await expect(scrapeCatalog({ http, userId: "u" })).rejects.toThrow(/browseItem/);
  });

  it("throws when a response is not JSON", async () => {
    const http = fakeHttp((u) => (u.pathname.endsWith("browseItem") ? new Error("Expected JSON from browseItem") : undefined));
    await expect(scrapeCatalog({ http, userId: "u" })).rejects.toThrow(/browseItem/);
  });

  describe("with a cache from the previous build", () => {
    const NOW = new Date("2026-12-01T00:00:00Z");
    const WEEK = 7 * 86_400_000;
    /** A weekly build date when the given show is NOT due for a full refresh. */
    const quietDay = (mxId: string) => {
      for (let w = 0; w < 8; w++) {
        const date = new Date(NOW.getTime() + w * WEEK);
        if (!inRefreshBucket(mxId, date)) return date;
      }
      throw new Error("no quiet week");
    };
    const refreshDay = (mxId: string) => {
      for (let w = 0; w < 8; w++) {
        const date = new Date(NOW.getTime() + w * WEEK);
        if (inRefreshBucket(mxId, date)) return date;
      }
      throw new Error("no refresh week");
    };
    const CD = "ee5f8ba6d087fc47627c1bb41bd9916d";
    const showCalls = (calls: string[]) => calls.filter((c) => c.includes("/detail/collection") || c.includes("tvshowepisodes"));

    async function firstRun() {
      return scrapeCatalog({ http: fakeHttp(mxRouter()), userId: "u" }, { now: NOW });
    }

    it("records a fingerprint and scrape time on shows", async () => {
      const show = (await firstRun()).find((t) => t.mxId === CD)!;
      expect(show.fingerprint).toBe("2:22");
      expect(show.scrapedAt).toBe(NOW.toISOString());
    });

    it("reuses a cached show when its season and episode counts are unchanged", async () => {
      const cache = await firstRun();
      const http = fakeHttp(mxRouter());
      const titles = await scrapeCatalog({ http, userId: "u" }, { cache, now: quietDay(CD) });
      expect(showCalls(http.calls)).toEqual([]);
      const show = titles.find((t) => t.mxId === CD)!;
      expect(show.episodes).toEqual(cache.find((t) => t.mxId === CD)!.episodes);
      expect(show.scrapedAt).toBe(NOW.toISOString());
    });

    it("rescrapes a show whose episode count changed", async () => {
      const cache = await firstRun();
      cache.find((t) => t.mxId === CD)!.fingerprint = "2:21";
      const http = fakeHttp(mxRouter());
      await scrapeCatalog({ http, userId: "u" }, { cache, now: quietDay(CD) });
      expect(showCalls(http.calls).length).toBeGreaterThan(0);
    });

    it("rescrapes a cached show in its refresh week", async () => {
      const cache = await firstRun();
      const http = fakeHttp(mxRouter());
      await scrapeCatalog({ http, userId: "u" }, { cache, now: refreshDay(CD) });
      expect(showCalls(http.calls).length).toBeGreaterThan(0);
    });

    it("reuses playlist facts when a video's path is unchanged", async () => {
      const cache = await firstRun();
      const http = fakeHttp(mxRouter());
      await scrapeCatalog({ http, userId: "u" }, { cache, now: quietDay(CD) });
      expect(http.calls.filter((c) => c.includes("cloudfront.net"))).toEqual([]);
    });

    it("re-reads a playlist once when saved data predates fixed qualities", async () => {
      const cache = await firstRun();
      const movie = cache.find((t) => t.kind === "movie")!;
      delete movie.video!.playlist;
      const http = fakeHttp(mxRouter());
      const titles = await scrapeCatalog({ http, userId: "u" }, { cache, now: quietDay(CD) });
      expect(http.calls.filter((c) => c.includes("cloudfront.net"))).toHaveLength(1);
      expect(titles.find((t) => t.mxId === movie.mxId)!.video!.playlist).toBeDefined();
    });

    it("re-checks every show in exactly one of any 4 weekly builds (same weekday each week)", () => {
      for (const id of [CD, "abc", "0f0f0f", "zzz", "11", "a1b2"]) {
        for (let start = 0; start < 4; start++) {
          const weeks = Array.from({ length: 4 }, (_, w) => inRefreshBucket(id, new Date(NOW.getTime() + (start + w) * WEEK)));
          expect(weeks.filter(Boolean)).toHaveLength(1);
        }
      }
    });

    it("spreads full refreshes across weeks instead of one big week", () => {
      const ids = Array.from({ length: 400 }, (_, i) => `show${i}`);
      const due = ids.filter((id) => inRefreshBucket(id, NOW)).length;
      expect(due).toBeGreaterThan(60);
      expect(due).toBeLessThan(140);
    });
  });

  describe("when a show's episodes cannot be fetched", () => {
    const failSeason = (router: (u: URL) => unknown) => (u: URL) =>
      u.pathname.endsWith("tvshowepisodes") ? new Error("fetch failed (ECONNRESET)") : router(u);

    it("skips that show, reports it, and finishes the scrape", async () => {
      const logs: string[] = [];
      const titles = await scrapeCatalog({ http: fakeHttp(failSeason(mxRouter())), userId: "u", log: (m) => logs.push(m) }, { maxShowFailureRate: 1 });
      expect(titles.some((t) => t.kind === "series")).toBe(false);
      expect(titles.filter((t) => t.kind === "movie")).toHaveLength(2);
      expect(logs.some((l) => l.includes("Campus Diaries") && l.includes("ECONNRESET"))).toBe(true);
    });

    it("keeps the cached version of a show it couldn't refresh", async () => {
      const cache = await scrapeCatalog({ http: fakeHttp(mxRouter()), userId: "u" });
      cache.find((t) => t.kind === "series")!.fingerprint = "0:0"; // force a refresh
      const titles = await scrapeCatalog({ http: fakeHttp(failSeason(mxRouter())), userId: "u" }, { cache, maxShowFailureRate: 1 });
      expect(titles.find((t) => t.kind === "series")?.episodes).toHaveLength(22);
    });

    it("aborts when more than the allowed share of shows fail", async () => {
      await expect(scrapeCatalog({ http: fakeHttp(failSeason(mxRouter())), userId: "u" }, { maxShowFailureRate: 0.1 }))
        .rejects.toThrow(/1 of 1 shows failed/);
    });
  });

  it("respects a title limit", async () => {
    const http = fakeHttp(mxRouter());
    expect(await scrapeCatalog({ http, userId: "u" }, { limit: 1 })).toHaveLength(1);
  });
});
