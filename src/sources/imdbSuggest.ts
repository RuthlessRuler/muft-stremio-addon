/** IMDb's public suggestion API (no key): title search returning id, year, type and stars. */
import { IMDB_SUGGEST } from "../config.js";
import type { Http } from "../http.js";
import type { Kind } from "../types.js";

export interface ImdbSuggestion {
  imdbId: string;
  title: string;
  year: number | null;
  kind: Kind | null;
  stars: string;
}

const KINDS: Record<string, Kind> = { movie: "movie", tvMovie: "movie", tvSeries: "series", tvMiniSeries: "series" };

export async function imdbSuggest(http: Http, query: string): Promise<ImdbSuggestion[]> {
  const d: any = await http.getJson(`${IMDB_SUGGEST}/${encodeURIComponent(query.trim().toLowerCase())}.json`);
  return (d?.d ?? [])
    .filter((x: any) => typeof x.id === "string" && x.id.startsWith("tt"))
    .map((x: any) => ({
      imdbId: x.id,
      title: x.l ?? "",
      year: typeof x.y === "number" ? x.y : null,
      kind: KINDS[x.qid] ?? null,
      stars: x.s ?? "",
    }));
}
