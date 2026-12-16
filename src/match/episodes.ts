/** Maps MX season/episode numbers onto TMDB's numbering. */
import type { EpisodeMode } from "../overrides.js";
import type { EpisodeMap, MxEpisode } from "../types.js";

type TmdbSeason = { season: number; episodeCount: number };

const describe = (counts: Array<[number, number]>) => counts.map(([s, n]) => `${s}:${n}`).join(", ");

export function mapEpisodes(
  mx: MxEpisode[],
  tmdbSeasons: TmdbSeason[],
  offset: { season?: number; episode?: number } = {},
  mode?: EpisodeMode,
): { map: EpisodeMap; skipped?: string } | { review: string } {
  const shifted = mx
    .map((e) => ({ ...e, season: e.season + (offset.season ?? 0), episode: e.episode + (offset.episode ?? 0) }))
    .filter((e) => e.season > 0 && e.episode > 0)
    .sort((a, b) => a.season - b.season || a.episode - b.episode);

  const mxCounts = new Map<number, number>();
  for (const e of shifted) mxCounts.set(e.season, (mxCounts.get(e.season) ?? 0) + 1);
  const tmdbCounts = new Map(tmdbSeasons.map((s) => [s.season, s.episodeCount]));
  const sortedTmdb = [...tmdbSeasons].sort((a, b) => a.season - b.season);

  // Verified by hand (data/verified.json): trust MX's numbering, or walk it across TMDB's seasons.
  if (mode === "as-is") return { map: new Map(shifted.map((e) => [`${e.season}:${e.episode}`, e])) };
  if (mode === "absolute") {
    const map: EpisodeMap = new Map();
    let i = 0;
    for (const s of sortedTmdb.filter((x) => x.season > 0)) {
      for (let e = 1; e <= s.episodeCount && i < shifted.length; e++) map.set(`${s.season}:${e}`, shifted[i++]);
    }
    return { map };
  }

  // 1. Sequence numbers line up: every MX season exists on TMDB with at least as many episodes.
  //    (MX often lacks TMDB's newest season, so fewer MX seasons is fine.)
  const fits = mxCounts.size > 0 && [...mxCounts].every(([s, n]) => (tmdbCounts.get(s) ?? 0) >= n);
  if (fits) {
    return { map: new Map(shifted.map((e) => [`${e.season}:${e.episode}`, e])) };
  }

  // 2. Different season split, same total: walk both in order.
  const tmdbTotal = sortedTmdb.reduce((n, s) => n + s.episodeCount, 0);
  if (shifted.length > 0 && shifted.length === tmdbTotal) {
    const map: EpisodeMap = new Map();
    let i = 0;
    for (const s of sortedTmdb) {
      for (let e = 1; e <= s.episodeCount; e++) map.set(`${s.season}:${e}`, shifted[i++]);
    }
    return { map };
  }

  // 3. Partial: publish only seasons whose episode counts are identical on both sides; skip the rest.
  const exact = [...mxCounts].filter(([s, n]) => tmdbCounts.get(s) === n).map(([s]) => s);
  if (exact.length) {
    const keep = new Set(exact);
    const skipped = [...mxCounts]
      .filter(([s]) => !keep.has(s))
      .map(([s, n]) => `S${s} (MX ${n} vs TMDB ${tmdbCounts.get(s) ?? 0})`)
      .join(", ");
    return { map: new Map(shifted.filter((e) => keep.has(e.season)).map((e) => [`${e.season}:${e.episode}`, e])), skipped };
  }

  return { review: `MX ${describe([...mxCounts])} vs TMDB ${describe(sortedTmdb.map((s) => [s.season, s.episodeCount]))}` };
}
