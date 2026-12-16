/** TMDB v3 client: candidates with credits, search, IMDb lookup, person credits, seasons. */
import { TMDB_API } from "../config.js";
import type { Http } from "../http.js";
import type { Candidate, Kind } from "../types.js";

export interface Tmdb {
  candidate(kind: Kind, tmdbId: number): Promise<Candidate>;
  search(kind: Kind, query: string, year?: number | null): Promise<number[]>;
  findByImdb(imdbId: string): Promise<{ kind: Kind; tmdbId: number } | null>;
  /** TMDB ids of titles of this kind the person worked on (cast or crew) within the year window. */
  personCredits(name: string, kind: Kind, yearFrom: number, yearTo: number): Promise<number[]>;
  /** Regular seasons (season 0 / specials excluded). */
  seasons(tvId: number): Promise<Array<{ season: number; episodeCount: number }>>;
}

const path = (kind: Kind) => (kind === "movie" ? "movie" : "tv");
const yearOf = (d: unknown) => {
  const y = Number(String(d ?? "").slice(0, 4));
  return y > 1900 ? y : null;
};
const uniq = <T>(xs: T[]) => [...new Set(xs)];

/** apiKey is a v3 key (sent as api_key) or a v4 read token starting with "eyJ" (sent as Bearer). */
export function createTmdb(http: Http, apiKey: string | undefined): Tmdb {
  if (!apiKey) throw new Error("TMDB_API_KEY is not set. Add it to .env or the environment.");
  const bearer = apiKey.startsWith("eyJ");
  const details = new Map<string, Promise<any>>();

  function get(p: string, q: Record<string, string> = {}) {
    const params = new URLSearchParams(bearer ? q : { ...q, api_key: apiKey! });
    const init = bearer ? { headers: { Authorization: `Bearer ${apiKey}` } } : undefined;
    return http.getJson<any>(`${TMDB_API}${p}?${params}`, init);
  }

  function detailsOf(kind: Kind, id: number) {
    const key = `${kind}:${id}`;
    if (!details.has(key)) {
      const append = kind === "movie" ? "credits,external_ids,alternative_titles" : "aggregate_credits,external_ids,alternative_titles";
      details.set(key, get(`/${path(kind)}/${id}`, { append_to_response: append }));
    }
    return details.get(key)!;
  }

  return {
    async candidate(kind, tmdbId) {
      const d = await detailsOf(kind, tmdbId);
      if (kind === "movie") {
        const title = d.title ?? "";
        return {
          tmdbId, kind, title,
          altTitles: uniq([d.original_title, ...(d.alternative_titles?.titles ?? []).map((t: any) => t.title)]).filter((t) => t && t !== title),
          year: yearOf(d.release_date),
          runtimeSec: d.runtime ? d.runtime * 60 : null,
          directors: uniq((d.credits?.crew ?? []).filter((c: any) => c.job === "Director").map((c: any) => c.name)),
          cast: (d.credits?.cast ?? []).slice(0, 30).map((c: any) => c.name),
          imdbId: d.external_ids?.imdb_id || null,
        };
      }
      const title = d.name ?? "";
      const crewDirectors = (d.aggregate_credits?.crew ?? [])
        .filter((c: any) => (c.jobs ?? []).some((j: any) => j.job === "Director"))
        .map((c: any) => c.name);
      return {
        tmdbId, kind, title,
        altTitles: uniq([d.original_name, ...(d.alternative_titles?.results ?? []).map((t: any) => t.title)]).filter((t) => t && t !== title),
        year: yearOf(d.first_air_date),
        runtimeSec: d.episode_run_time?.[0] ? d.episode_run_time[0] * 60 : null,
        directors: uniq([...(d.created_by ?? []).map((c: any) => c.name), ...crewDirectors]),
        cast: (d.aggregate_credits?.cast ?? []).slice(0, 30).map((c: any) => c.name),
        imdbId: d.external_ids?.imdb_id || null,
        episodeCounts: (d.seasons ?? []).filter((s: any) => s.season_number > 0).map((s: any) => s.episode_count),
      };
    },

    async search(kind, query, year) {
      const q: Record<string, string> = { query };
      if (year) q[kind === "movie" ? "year" : "first_air_date_year"] = String(year);
      const d = await get(`/search/${path(kind)}`, q);
      return (d.results ?? []).slice(0, 10).map((r: any) => r.id);
    },

    async findByImdb(imdbId) {
      const d = await get(`/find/${imdbId}`, { external_source: "imdb_id" });
      if (d.movie_results?.[0]) return { kind: "movie", tmdbId: d.movie_results[0].id };
      if (d.tv_results?.[0]) return { kind: "series", tmdbId: d.tv_results[0].id };
      return null;
    },

    async personCredits(name, kind, yearFrom, yearTo) {
      const people = await get("/search/person", { query: name });
      const person = people.results?.[0];
      if (!person) return [];
      const credits = await get(`/person/${person.id}/combined_credits`);
      const media = kind === "movie" ? "movie" : "tv";
      return uniq(
        [...(credits.cast ?? []), ...(credits.crew ?? [])]
          .filter((c: any) => c.media_type === media)
          .filter((c: any) => {
            const y = yearOf(c.release_date ?? c.first_air_date);
            return y !== null && y >= yearFrom && y <= yearTo;
          })
          .map((c: any) => c.id as number),
      );
    },

    async seasons(tvId) {
      const d = await detailsOf("series", tvId);
      return (d.seasons ?? [])
        .filter((s: any) => s.season_number > 0)
        .map((s: any) => ({ season: s.season_number, episodeCount: s.episode_count }));
    },
  };
}
