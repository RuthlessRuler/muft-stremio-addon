import { describe, expect, it } from "vitest";
import { fetchJustWatchMx } from "../src/sources/justwatch.js";
import { createTmdb } from "../src/sources/tmdb.js";
import { imdbSuggest } from "../src/sources/imdbSuggest.js";
import { fakeHttp, fixtureJson } from "./helpers/fakeHttp.js";

describe("JustWatch", () => {
  it("maps nodes and follows endCursor", async () => {
    const http = fakeHttp((_u, init) => {
      const { variables } = JSON.parse(String(init?.body));
      return fixtureJson(variables.after ? "sources/jw-page2.json" : "sources/jw-page1.json");
    });
    const titles = await fetchJustWatchMx(http);
    expect(titles).toHaveLength(4);
    expect(titles[0]).toMatchObject({ kind: "series", title: "Campus Diaries", imdbId: "tt15295490", tmdbId: 155056 });
    expect(titles[0].mxUrls[0]).toMatch(/^https:\/\/www\.mxplayer\.in\/show\//);
    expect(http.inits[0]?.method).toBe("POST");
    expect(JSON.parse(String(http.inits[1]?.body)).variables.after).toBe("Mg==");
  });

  it("throws on GraphQL errors", async () => {
    const http = fakeHttp(() => ({ errors: [{ message: "rate limited" }] }));
    await expect(fetchJustWatchMx(http)).rejects.toThrow(/rate limited/);
  });
});

describe("TMDB", () => {
  const routes = (u: URL) => {
    const p = u.pathname;
    if (p === "/3/movie/905558") return fixtureJson("sources/tmdb-movie-varisu.json");
    if (p === "/3/tv/155056") return fixtureJson("sources/tmdb-tv-campus.json");
    if (p === "/3/search/movie") return fixtureJson("sources/tmdb-search-movie.json");
    if (p === "/3/find/tt15295490") return fixtureJson("sources/tmdb-find.json");
    if (p === "/3/search/person") return fixtureJson("sources/tmdb-search-person.json");
    if (p === "/3/person/2001/combined_credits") return fixtureJson("sources/tmdb-person-credits.json");
    return undefined;
  };

  it("throws a clear error when the key is missing", () => {
    expect(() => createTmdb(fakeHttp(routes), undefined)).toThrow(/TMDB_API_KEY/);
    expect(() => createTmdb(fakeHttp(routes), "")).toThrow(/TMDB_API_KEY/);
  });

  it("sends a v3 key as api_key and a v4 token as a Bearer header", async () => {
    const v3 = fakeHttp(routes);
    await createTmdb(v3, "abc123").candidate("movie", 905558);
    expect(new URL(v3.calls[0]).searchParams.get("api_key")).toBe("abc123");

    const v4 = fakeHttp(routes);
    await createTmdb(v4, "eyJhbGciOi.token").candidate("movie", 905558);
    expect(new URL(v4.calls[0]).searchParams.has("api_key")).toBe(false);
    expect((v4.inits[0]?.headers as Record<string, string>).Authorization).toBe("Bearer eyJhbGciOi.token");
  });

  it("builds a movie candidate", async () => {
    const c = await createTmdb(fakeHttp(routes), "k").candidate("movie", 905558);
    expect(c).toEqual({
      tmdbId: 905558, kind: "movie", title: "Varisu",
      altTitles: ["வாரிசு", "Vaarasudu", "Varisu (Hindi)"],
      year: 2023, runtimeSec: 169 * 60,
      directors: ["Vamshi Paidipally"],
      cast: ["Joseph Vijay", "Rashmika Mandanna", "Prakash Raj", "Shaam"],
      imdbId: "tt11998558",
    });
  });

  it("builds a series candidate with episode directors", async () => {
    const c = await createTmdb(fakeHttp(routes), "k").candidate("series", 155056);
    expect(c).toMatchObject({ tmdbId: 155056, kind: "series", title: "Campus Diaries", year: 2022, runtimeSec: null, imdbId: "tt15295490" });
    expect(c.directors).toEqual(["Prem Mistry"]);
    expect(c.cast).toContain("Saloni Gaur");
    expect(c.episodeCounts).toEqual([12, 10]);
  });

  it("lists seasons without specials, reusing the details call", async () => {
    const http = fakeHttp(routes);
    const tmdb = createTmdb(http, "k");
    await tmdb.candidate("series", 155056);
    expect(await tmdb.seasons(155056)).toEqual([{ season: 1, episodeCount: 12 }, { season: 2, episodeCount: 10 }]);
    expect(http.calls.filter((c) => c.includes("/tv/155056"))).toHaveLength(1);
  });

  it("searches, finds by IMDb id, and walks person credits in a year window", async () => {
    const tmdb = createTmdb(fakeHttp(routes), "k");
    expect(await tmdb.search("movie", "Varisu", 2023)).toEqual([905558, 111]);
    expect(await tmdb.findByImdb("tt15295490")).toEqual({ kind: "series", tmdbId: 155056 });
    expect(await tmdb.personCredits("Chella Ayyavu", "movie", 2017, 2019)).toEqual([520001]);
  });
});

describe("IMDb suggestion", () => {
  it("maps kinds and drops non-title entries", async () => {
    const http = fakeHttp(() => fixtureJson("sources/imdb-varisu.json"));
    const r = await imdbSuggest(http, "Varisu");
    expect(r[0]).toEqual({ imdbId: "tt11998558", title: "Varisu", year: 2023, kind: "movie", stars: expect.any(String) });
    expect(r.find((x) => x.imdbId === "tt37284395")?.kind).toBe("series");
    expect(r.every((x) => x.imdbId.startsWith("tt"))).toBe(true);
    expect(http.calls[0]).toBe("https://v3.sg.media-imdb.com/suggestion/x/varisu.json");
  });
});
