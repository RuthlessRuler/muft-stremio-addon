/** JustWatch: every title it lists on MX Player in India, with IMDb/TMDB IDs and MX page URLs. */
import { JUSTWATCH_API } from "../config.js";
import type { Http } from "../http.js";
import type { Kind } from "../types.js";

export interface JustWatchTitle {
  kind: Kind;
  title: string;
  year: number | null;
  imdbId: string | null;
  tmdbId: number | null;
  mxUrls: string[];
}

const QUERY = `query Q($after: String) {
  popularTitles(country: IN, first: 100, after: $after, filter: {packages: ["mxp"]}) {
    pageInfo { hasNextPage endCursor }
    edges { node {
      objectType
      content(country: IN, language: "en") { title originalReleaseYear externalIds { imdbId tmdbId } }
      offers(country: IN, platform: WEB, filter: {packages: ["mxp"]}) { standardWebURL }
    } }
  }
}`;

export async function fetchJustWatchMx(http: Http): Promise<JustWatchTitle[]> {
  const out: JustWatchTitle[] = [];
  let after: string | null = null;
  for (;;) {
    const res: any = await http.getJson(JUSTWATCH_API, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query: QUERY, variables: { after } }),
    });
    if (res?.errors?.length) throw new Error(`JustWatch: ${res.errors.map((e: any) => e.message).join("; ")}`);
    const page = res?.data?.popularTitles;
    if (!page) throw new Error("JustWatch: unexpected response");
    for (const { node } of page.edges) {
      const c = node.content ?? {};
      const ids = c.externalIds ?? {};
      out.push({
        kind: node.objectType === "SHOW" ? "series" : "movie",
        title: c.title ?? "",
        year: c.originalReleaseYear ?? null,
        imdbId: ids.imdbId || null,
        tmdbId: ids.tmdbId ? Number(ids.tmdbId) : null,
        mxUrls: [...new Set<string>((node.offers ?? []).map((o: any) => o.standardWebURL).filter(Boolean))],
      });
    }
    if (!page.pageInfo?.hasNextPage) return out;
    after = page.pageInfo.endCursor;
  }
}
