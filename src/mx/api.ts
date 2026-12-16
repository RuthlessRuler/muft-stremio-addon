/** Thin client for MX Player's web API. */
import { MX_API, MX_PARAMS, MX_SEO } from "../config.js";
import type { Http } from "../http.js";

export type MxRaw = Record<string, any>;

export interface MxApi {
  /** type "1" = movies, "2" = shows. */
  browse(type: "1" | "2", page: number): Promise<{ items: MxRaw[]; next: string | null; totalCount: number }>;
  detail(type: "movie" | "episode", id: string): Promise<MxRaw>;
  /** Season containers of a show, with MX season numbers. */
  seasons(showId: string): Promise<Array<{ id: string; sequence: number }>>;
  /** All episodes of a season, following pagination. */
  seasonEpisodes(seasonId: string): Promise<MxRaw[]>;
  /** Resolves an mxplayer.in path; for episodes/seasons also returns the parent show id. */
  seoResolve(path: string): Promise<{ type: string; id: string; showId: string | null } | null>;
}

export function createMxApi(http: Http, userId: string): MxApi {
  const params = MX_PARAMS(userId);
  const get = (path: string, q: Record<string, string>) =>
    http.getJson<MxRaw>(`${MX_API}${path}?${new URLSearchParams({ ...q, ...params })}`);

  function expectArray(value: unknown, endpoint: string): MxRaw[] {
    if (!Array.isArray(value)) throw new Error(`Unexpected response from ${endpoint}: no items list`);
    return value;
  }

  return {
    async browse(type, page) {
      const d = await get("/detail/browseItem", { type, pageSize: "50", pageNum: String(page), isCustomized: "true" });
      return { items: expectArray(d?.items, "browseItem"), next: d.next ?? null, totalCount: d.totalCount ?? 0 };
    },

    async detail(type, id) {
      return get("/detail/video", { type, id });
    },

    async seasons(showId) {
      const d = await get("/detail/collection", { type: "tvshow", id: showId });
      const tabs = expectArray(d?.tabs, "collection");
      return tabs
        .filter((t) => t.type === "tvshowepisodes")
        .flatMap((t) => t.containers ?? [])
        .filter((c: MxRaw) => c.type === "season" && c.id)
        .map((c: MxRaw) => ({ id: String(c.id), sequence: Number(c.sequence) }));
    },

    async seasonEpisodes(seasonId) {
      const all: MxRaw[] = [];
      const seen = new Set<string>();
      let next = "";
      // MX keeps returning a "next" cursor after the last episode; an empty page ends the season.
      for (;;) {
        const d = await get("/detail/tab/tvshowepisodes", {
          type: "season", id: seasonId, sortOrder: "0", ...Object.fromEntries(new URLSearchParams(next)),
        });
        const items = expectArray(d?.items ?? [], "tvshowepisodes");
        all.push(...items);
        next = d.next ?? "";
        if (!items.length || !next || seen.has(next)) break;
        seen.add(next);
      }
      return all;
    },

    async seoResolve(path) {
      const d = await http.getJson<MxRaw>(`${MX_SEO}?${new URLSearchParams({ url: path, ...params })}`);
      const data = d?.data;
      if (!data?.id) return null;
      const show = data.dependencies?.tvshow;
      return { type: String(data.type), id: String(data.id), showId: show?.id ? String(show.id) : null };
    },
  };
}
