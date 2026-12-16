import { describe, expect, it, vi } from "vitest";
import { mapTitles, type Attempt, type Sources } from "../src/match/mapTitles.js";
import { inRefreshBucket } from "../src/mx/scrape.js";
import { emptyOverrides, type Overrides } from "../src/overrides.js";
import type { Candidate, MxTitle, TitleMapping } from "../src/types.js";
import type { JustWatchTitle } from "../src/sources/justwatch.js";

const mx = (o: Partial<MxTitle>): MxTitle => ({
  mxId: "m1", kind: "movie", title: "X", year: 2020, runtimeSec: null, languages: ["Hindi"],
  directors: [], actors: [], publisher: null, webUrl: "", ...o,
});
const cand = (o: Partial<Candidate>): Candidate => ({
  tmdbId: 1, kind: "movie", title: "Y", altTitles: [], year: 2020, runtimeSec: null,
  directors: [], cast: [], imdbId: null, ...o,
});

/** Fake sources: candidates by tmdbId; search/suggest/person results by query. */
function fakeSources(o: {
  candidates?: Candidate[];
  justWatch?: JustWatchTitle[];
  seo?: Record<string, { type: string; id: string; showId: string | null }>;
  search?: Record<string, number[]>;
  person?: Record<string, number[]>;
  imdb?: Record<string, Array<{ imdbId: string; title: string; year: number | null; kind: "movie" | "series" | null; stars: string }>>;
} = {}): Sources & { calls: string[]; personArgs: Array<[string, number, number]> } {
  const personArgs: Array<[string, number, number]> = [];
  const calls: string[] = [];
  const byId = new Map((o.candidates ?? []).map((c) => [`${c.kind}:${c.tmdbId}`, c]));
  return {
    calls,
    personArgs,
    justWatch: o.justWatch ?? [],
    async seoResolve(path) { calls.push(`seo ${path}`); return o.seo?.[path] ?? null; },
    async imdbSuggest(q) { calls.push(`imdb ${q}`); return o.imdb?.[q] ?? []; },
    tmdb: {
      async candidate(kind, id) {
        calls.push(`candidate ${kind}:${id}`);
        const c = byId.get(`${kind}:${id}`);
        if (!c) throw new Error(`no candidate ${kind}:${id}`);
        return c;
      },
      async search(_kind, q) { calls.push(`search ${q}`); return o.search?.[q] ?? []; },
      async findByImdb() { return null; },
      async personCredits(name, _kind, from, to) { calls.push(`person ${name}`); personArgs.push([name, from, to]); return o.person?.[name] ?? []; },
    },
  };
}

const overrides = (o: Partial<Overrides> = {}): Overrides => ({ ...emptyOverrides(), ...o });

describe("mapTitles", () => {
  it("accepts a JustWatch deep link without verification", async () => {
    const title = mx({ mxId: "cd", kind: "series", title: "Campus Diaries", year: 2022 });
    const src = fakeSources({
      justWatch: [{ kind: "series", title: "Campus Diaries", year: 2022, imdbId: "tt15295490", tmdbId: 155056,
        mxUrls: ["https://www.mxplayer.in/show/watch-campus-diaries/season-1/episode-1-online-c7c4"] }],
      seo: { "/show/watch-campus-diaries/season-1/episode-1-online-c7c4": { type: "episode", id: "c7c4", showId: "cd" } },
      candidates: [cand({ tmdbId: 155056, kind: "series", title: "Something Else", imdbId: "tt15295490" })],
    });
    const { mappings, review } = await mapTitles([title], [], src, overrides());
    expect(review).toEqual([]);
    expect(mappings).toEqual([expect.objectContaining({ mxId: "cd", kind: "series", tmdbId: 155056, imdbId: "tt15295490", evidence: "justwatch-link" })]);
  });

  it("accepts a unique verified candidate and records which facts passed", async () => {
    const title = mx({ title: "Varisu", year: 2023, actors: ["Rashmika Mandanna", "Shaam"] });
    const src = fakeSources({
      search: { Varisu: [905558, 111] },
      candidates: [
        cand({ tmdbId: 905558, title: "Varisu", year: 2023, cast: ["Rashmika Mandanna", "Shaam"], imdbId: "tt11998558" }),
        cand({ tmdbId: 111, title: "Pudhu Varisu", year: 1990 }),
      ],
    });
    const { mappings } = await mapTitles([title], [], src, overrides());
    expect(mappings).toEqual([expect.objectContaining({ tmdbId: 905558, imdbId: "tt11998558", year: 2023, evidence: "verified:title,cast" })]);
  });

  it("two passing candidates go to review", async () => {
    const title = mx({ title: "Twin", actors: ["A B", "C D"] });
    const src = fakeSources({
      search: { Twin: [1, 2] },
      candidates: [cand({ tmdbId: 1, title: "Twin", cast: ["A B", "C D"] }), cand({ tmdbId: 2, title: "Twin", cast: ["A B", "C D"] })],
    });
    const { mappings, review } = await mapTitles([title], [], src, overrides());
    expect(mappings).toEqual([]);
    expect(review).toEqual([expect.objectContaining({ mxId: "m1", reason: "ambiguous" })]);
    expect(review[0].candidates).toHaveLength(2);
  });

  it("no passing candidate goes to review with the candidates' checks", async () => {
    const title = mx({ title: "Lonely" });
    const src = fakeSources({ search: { Lonely: [5] }, candidates: [cand({ tmdbId: 5, title: "Lonely" })] });
    const { mappings, review } = await mapTitles([title], [], src, overrides());
    expect(mappings).toEqual([]);
    expect(review[0]).toMatchObject({ reason: "no-match", candidates: [{ tmdbId: 5, checks: { title: true, cast: false } }] });
  });

  it("searches by credits only when title search finds no match", async () => {
    const singham = mx({ title: "The Fighter Man Singham 2", year: 2018, directors: ["Chella Ayyavu"], actors: ["Vishnu Vishal", "Regina Cassandra"] });
    const src = fakeSources({
      person: { "Chella Ayyavu": [520001] },
      candidates: [cand({ tmdbId: 520001, title: "Silukkuvarupatti Singam", year: 2018, directors: ["Chella"], cast: ["Vishnu Vishal", "Regina Cassandra"], imdbId: "tt7853260" })],
    });
    const { mappings } = await mapTitles([singham], [], src, overrides());
    expect(mappings[0]).toMatchObject({ tmdbId: 520001, evidence: "verified:director,cast" });

    const found = fakeSources({ search: { Varisu: [9] }, candidates: [cand({ tmdbId: 9, title: "Varisu", cast: ["A B", "C D"] })] });
    await mapTitles([mx({ title: "Varisu", directors: ["Z"], actors: ["A B", "C D"] })], [], found, overrides());
    expect(found.calls.some((c) => c.startsWith("person"))).toBe(false);
  });

  it("language versions share a TMDB title", async () => {
    const credits = { directors: ["Arun Matheswaran"], actors: ["Dhanush", "Shiva Rajkumar", "Priyanka Mohan"] };
    const titles = [
      mx({ mxId: "cm", title: "Captain Miller", year: 2024, languages: ["Tamil"], ...credits }),
      mx({ mxId: "cmh", title: "Captain Miller (Hindi)", year: 2024, ...credits }),
    ];
    const src = fakeSources({
      search: { "Captain Miller": [3] },
      candidates: [cand({ tmdbId: 3, title: "Captain Miller", year: 2024, directors: ["Arun Matheswaran"], cast: ["Dhanush", "Shiva Rajkumar"] })],
    });
    const { mappings, review } = await mapTitles(titles, [], src, overrides());
    expect(review).toEqual([]);
    expect(mappings.map((m) => [m.mxId, m.tmdbId])).toEqual([["cm", 3], ["cmh", 3]]);
  });

  it("collision that is not a language variant goes to review", async () => {
    const credits = { directors: ["Jeethu Joseph"], actors: ["Mohanlal", "Meena"] };
    const titles = [
      mx({ mxId: "d1", title: "Drishyam", year: 2021, ...credits }),
      mx({ mxId: "d2", title: "Drishyam 2", year: 2021, ...credits }),
    ];
    const src = fakeSources({
      search: { Drishyam: [7], "Drishyam 2": [7] },
      candidates: [cand({ tmdbId: 7, title: "Drishyam 2", year: 2021, directors: ["Jeethu Joseph"], cast: ["Mohanlal", "Meena"] })],
    });
    const { mappings, review } = await mapTitles(titles, [], src, overrides());
    expect(mappings).toEqual([]);
    expect(review.map((r) => [r.mxId, r.reason])).toEqual([["d1", "collision"], ["d2", "collision"]]);
  });

  describe("renamed language versions", () => {
    const run = (titles: MxTitle[], cand0: Candidate, search: Record<string, number[]>) =>
      mapTitles(titles, [], fakeSources({ search, candidates: [cand0] }), overrides());

    it("accepts different titles when director and two actors agree", async () => {
      const { mappings, review } = await run(
        [
          mx({ mxId: "b", title: "Bigil", year: 2019, languages: ["Tamil"], directors: ["Atlee"], actors: ["Vijay", "Nayanthara"] }),
          mx({ mxId: "w", title: "Whistle", year: 2019, languages: ["Telugu"], directors: ["Atlee"], actors: ["Vijay", "Nayanthara", "Jackie Shroff"] }),
        ],
        cand({ tmdbId: 4, title: "Bigil", altTitles: ["Whistle"], year: 2019, directors: ["Atlee"], cast: ["Vijay", "Nayanthara"] }),
        { Bigil: [4], Whistle: [4] },
      );
      expect(review).toEqual([]);
      expect(mappings.map((m) => m.mxId)).toEqual(["b", "w"]);
    });

    it("tolerates typos in credits between versions", async () => {
      const { review } = await run(
        [
          mx({ mxId: "c", title: "Custody", year: 2023, directors: ["Venkat Prabhu"], actors: ["Naga Chaitanya", "Krithi Shetty"] }),
          mx({ mxId: "ct", title: "Custody (Tamil)", year: 2023, directors: ["Venakt Prabhu"], actors: ["Naga Chaitanya Akkineni", "Krithi Shetty"] }),
        ],
        cand({ tmdbId: 5, title: "Custody", year: 2023, directors: ["Venkat Prabhu"], cast: ["Naga Chaitanya", "Krithi Shetty"] }),
        { Custody: [5] },
      );
      expect(review).toEqual([]);
    });

    it("rejects a sequel even when credits agree", async () => {
      const credits = { year: 2011, directors: ["Hari"], actors: ["Dhanush", "Tamannaah Bhatia"] };
      const { mappings, review } = await run(
        [mx({ mxId: "m1", title: "Meri Taqat Mera Faisla", ...credits }), mx({ mxId: "m2", title: "Meri Taqat Mera Faisla 2", ...credits })],
        cand({ tmdbId: 6, title: "Venghai", year: 2011, directors: ["Hari"], cast: ["Dhanush", "Tamannaah Bhatia"] }),
        { "Meri Taqat Mera Faisla": [6], "Meri Taqat Mera Faisla 2": [6] },
      );
      expect(mappings).toEqual([]);
      expect(review.map((r) => r.reason)).toEqual(["collision", "collision"]);
    });

    it("rejects a spin-off whose title starts with the other", async () => {
      const credits = { kind: "series" as const, year: 2008, directors: ["Asit Modi"], actors: ["Dilip Joshi", "Disha Vakani"] };
      const { mappings } = await run(
        [mx({ mxId: "t", title: "Taarak Mehta Ka Ooltah Chashmah", ...credits }), mx({ mxId: "ts", title: "Taarak Mehta Ka Ooltah Chashmah Specials", ...credits })],
        cand({ tmdbId: 7, kind: "series", title: "Taarak Mehta Ka Ooltah Chashmah", year: 2008, directors: ["Asit Modi"], cast: ["Dilip Joshi", "Disha Vakani"] }),
        { "Taarak Mehta Ka Ooltah Chashmah": [7], "Taarak Mehta Ka Ooltah Chashmah Specials": [7] },
      );
      expect(mappings).toEqual([]);
    });

    it("rejects different titles that share only the director", async () => {
      const { mappings } = await run(
        [
          mx({ mxId: "a", title: "Theri", year: 2019, directors: ["Atlee"], actors: ["Vijay", "Samantha"] }),
          mx({ mxId: "z", title: "Whistle", year: 2019, directors: ["Atlee"], actors: ["Nayanthara", "Jackie Shroff"] }),
        ],
        cand({ tmdbId: 4, title: "Bigil", altTitles: ["Whistle", "Theri"], year: 2019, directors: ["Atlee"], cast: ["Vijay", "Samantha", "Nayanthara", "Jackie Shroff"] }),
        { Theri: [4], Whistle: [4] },
      );
      expect(mappings).toEqual([]);
    });
  });

  describe("remembered failures", () => {
    const NOW = new Date("2026-12-01T00:00:00Z");
    /** A weekly build date when the title is (or isn't) due for its retry. */
    const dayWhere = (id: string, refresh: boolean) => {
      for (let w = 0; w < 8; w++) {
        const date = new Date(NOW.getTime() + w * 7 * 86_400_000);
        if (inRefreshBucket(id, date) === refresh) return date;
      }
      throw new Error("no such week");
    };
    const failed = (o: Partial<Attempt> = {}): Attempt => ({
      mxId: "m1", title: "X", reason: "no-match", candidates: [], mxTitle: "X", mxYear: 2020, at: "2026-11-30T00:00:00.000Z", ...o,
    });

    it("skips a title that failed recently and keeps it in review", async () => {
      const src = fakeSources();
      const { review, attempts } = await mapTitles([mx({})], [], src, overrides(), undefined, { attempts: [failed()], now: dayWhere("m1", false) });
      expect(src.calls).toEqual([]);
      expect(review).toEqual([expect.objectContaining({ mxId: "m1", reason: "no-match" })]);
      expect(attempts).toEqual([failed()]);
    });

    it("retries a failed title in its refresh week", async () => {
      const src = fakeSources();
      await mapTitles([mx({})], [], src, overrides(), undefined, { attempts: [failed()], now: dayWhere("m1", true) });
      expect(src.calls.some((c) => c.startsWith("search"))).toBe(true);
    });

    it("retries when the MX title or year changed", async () => {
      const src = fakeSources();
      await mapTitles([mx({ year: 2021 })], [], src, overrides(), undefined, { attempts: [failed()], now: dayWhere("m1", false) });
      expect(src.calls.some((c) => c.startsWith("search"))).toBe(true);
    });

    it("always retries titles that failed with an error", async () => {
      const src = fakeSources();
      await mapTitles([mx({})], [], src, overrides(), undefined, { attempts: [failed({ reason: "error: HTTP 500" })], now: dayWhere("m1", false) });
      expect(src.calls.some((c) => c.startsWith("search"))).toBe(true);
    });

    it("records new failures with the MX title, year and time, but not errors", async () => {
      const src = fakeSources();
      src.tmdb.search = vi.fn(async (_k, q) => { if (q === "Flaky") throw new Error("HTTP 500"); return []; });
      const { attempts } = await mapTitles(
        [mx({ mxId: "a", title: "Lonely", year: 2019 }), mx({ mxId: "b", title: "Flaky" })],
        [], src, overrides(), undefined, { now: NOW },
      );
      expect(attempts).toEqual([expect.objectContaining({ mxId: "a", reason: "no-match", mxTitle: "Lonely", mxYear: 2019, at: NOW.toISOString() })]);
    });
  });

  it("reuses prior mappings without calling sources", async () => {
    const prior: TitleMapping[] = [{ mxId: "m1", kind: "movie", tmdbId: 42, imdbId: "tt42", evidence: "verified:title,cast", year: 2020, mxTitle: "X", mxYear: 2020 }];
    const src = fakeSources();
    const { mappings } = await mapTitles([mx({})], prior, src, overrides());
    expect(mappings).toEqual(prior);
    expect(src.calls).toEqual([]);
  });

  it("re-matches when the MX title or year changed", async () => {
    const prior: TitleMapping[] = [{ mxId: "m1", kind: "movie", tmdbId: 42, imdbId: "tt42", evidence: "verified:title,cast", year: 2020, mxTitle: "Old Name", mxYear: 2020 }];
    const src = fakeSources();
    const { mappings, review } = await mapTitles([mx({ title: "New Name" })], prior, src, overrides());
    expect(mappings).toEqual([]);
    expect(review[0].reason).toBe("no-match");
  });

  it("honours force, block and skip overrides", async () => {
    const src = fakeSources({
      search: { Blocked: [8, 9] },
      candidates: [
        cand({ tmdbId: 77, title: "Forced", imdbId: "tt77" }),
        cand({ tmdbId: 8, title: "Blocked", cast: ["A B", "C D"] }),
        cand({ tmdbId: 9, title: "Blocked", cast: ["A B", "C D"] }),
      ],
    });
    const { mappings, review } = await mapTitles(
      [mx({ mxId: "f", title: "Whatever" }), mx({ mxId: "b", title: "Blocked", actors: ["A B", "C D"] }), mx({ mxId: "s", title: "Skipped" })],
      [], src,
      overrides({ force: [{ mxId: "f", kind: "movie", tmdbId: 77 }], block: [{ mxId: "b", tmdbId: 9 }], skip: ["s"] }),
    );
    expect(mappings.map((m) => [m.mxId, m.tmdbId, m.evidence])).toEqual([["f", 77, "override"], ["b", 8, "verified:title,cast"]]);
    expect(review).toEqual([]);
    expect(src.calls.some((c) => c.includes("Skipped"))).toBe(false);
  });

  it("uses IMDb's lead actors when TMDB lists no cast", async () => {
    const src = fakeSources({
      search: { Johri: [5] },
      candidates: [cand({ tmdbId: 5, kind: "series", title: "Johri", year: 2021, cast: [], imdbId: "tt123" })],
      imdb: { Johri: [{ imdbId: "tt123", title: "Johri", year: 2021, kind: "series", stars: "Nishant Malkani, Charu Asopa" }] },
    });
    const { mappings } = await mapTitles([mx({ kind: "series", title: "Johri", year: 2021, actors: ["Nishant Malkhani", "Charu Asopa"] })], [], src, overrides());
    expect(mappings[0]).toMatchObject({ tmdbId: 5, evidence: "verified:title,cast" });
  });

  it("searches credits up to 15 years back for renamed dubs", async () => {
    const src = fakeSources();
    await mapTitles([mx({ title: "Don", year: 2021, directors: ["Gopichand Malineni"], actors: ["Ravi Teja"] })], [], src, overrides());
    expect(src.personArgs[0]).toEqual(["Gopichand Malineni", 2006, 2022]);
  });

  it("records a matching episode count in the evidence", async () => {
    const episodes = Array.from({ length: 40 }, (_, i) => ({ mxId: `e${i}`, hls: "h", drm: false, maxHeight: null, subtitleLangs: [], season: 1, episode: i + 1 }));
    const src = fakeSources({ search: { Peacock: [9] }, candidates: [cand({ tmdbId: 9, kind: "series", title: "Peacock", episodeCounts: [40] })] });
    const { mappings } = await mapTitles([mx({ kind: "series", title: "Peacock", episodes })], [], src, overrides());
    expect(mappings[0].evidence).toBe("verified:title,episodes");
  });

  it("labels a forced mapping with the evidence the force entry gives", async () => {
    const src = fakeSources({ candidates: [cand({ tmdbId: 77, title: "Forced" })] });
    const { mappings } = await mapTitles([mx({ mxId: "f" })], [], src,
      overrides({ force: [{ mxId: "f", kind: "movie", tmdbId: 77, evidence: "verified-external" }] }));
    expect(mappings[0].evidence).toBe("verified-external");
  });

  it("puts a title whose lookups fail into review instead of aborting", async () => {
    const src = fakeSources();
    src.tmdb.search = vi.fn(async () => { throw new Error("HTTP 500"); });
    const { review } = await mapTitles([mx({ title: "Flaky" })], [], src, overrides());
    expect(review[0]).toMatchObject({ reason: expect.stringContaining("error") });
  });
});
