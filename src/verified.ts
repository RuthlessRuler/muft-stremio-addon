/**
 * Mappings checked against independent sources (Wikipedia, Moviebuff, IMDb AKAs, …), kept in
 * data/verified.json. They act as ground truth: confirmed pairs are published regardless of the
 * automatic rules; refuted pairs are blocked and, when known, mapped to the real original.
 * Hand-written overrides.json still wins over this list.
 */
import { existsSync, readFileSync } from "node:fs";
import type { EpisodeMode, Overrides } from "./overrides.js";
import type { Kind } from "./types.js";

export interface VerifiedEntry {
  mxId: string;
  mxTitle: string;
  kind: Kind;
  /** The TMDB id that was checked (null for "not-on-tmdb"). */
  tmdbId: number | null;
  /** "not-on-tmdb": searched and confirmed missing; kept out of the review report. */
  verdict: "same" | "different" | "unsure" | "not-on-tmdb";
  evidence: string;
  url: string | null;
  checkedAt: string;
  /** For "different": the real original's TMDB id, if found. */
  correctTmdbId?: number | null;
  /** For "different": the real original's title, for humans. */
  correctTitle?: string | null;
  /**
   * false = right title but don't publish, e.g. a re-cut series whose episodes don't line up
   * with TMDB's (Talaq = Halala re-edited into 4 long episodes).
   */
  publish?: boolean;
  /** Shift added to MX's season/episode numbers before mapping (e.g. MX S1 = TMDB S2). */
  episodeOffset?: { season?: number; episode?: number } | null;
  /** See Overrides.episodeMode. */
  episodes?: EpisodeMode;
  note?: string;
}

export const VERIFIED_EVIDENCE = "verified-external";

export function loadVerified(path: string): VerifiedEntry[] {
  return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : [];
}

export function applyVerified(overrides: Overrides, verified: VerifiedEntry[]): Overrides {
  const manual = new Set([...overrides.force.map((f) => f.mxId), ...overrides.skip]);
  const force = [...overrides.force];
  const block = [...overrides.block];
  const skip = [...overrides.skip];
  const episodeOffset = { ...overrides.episodeOffset };
  const episodeMode = { ...overrides.episodeMode };
  const settled = [...overrides.settled];
  for (const v of verified) {
    if (manual.has(v.mxId)) continue;
    if (v.verdict === "not-on-tmdb") {
      settled.push(v.mxId);
      // A TMDB id named here is one that was checked and refuted.
      if (v.tmdbId) block.push({ mxId: v.mxId, tmdbId: v.tmdbId });
      continue;
    }
    if (v.publish === false && (v.verdict === "same" || v.verdict === "different")) {
      skip.push(v.mxId);
      continue;
    }
    const tmdbId = v.verdict === "same" ? v.tmdbId : v.verdict === "different" ? v.correctTmdbId : null;
    if (v.verdict === "different" && v.tmdbId) block.push({ mxId: v.mxId, tmdbId: v.tmdbId });
    if (!tmdbId) continue;
    force.push({ mxId: v.mxId, kind: v.kind, tmdbId, evidence: VERIFIED_EVIDENCE });
    if (v.episodeOffset && !(v.mxId in episodeOffset)) episodeOffset[v.mxId] = v.episodeOffset;
    if (v.episodes && !(v.mxId in episodeMode)) episodeMode[v.mxId] = v.episodes;
  }
  return { ...overrides, force, block, skip, episodeOffset, episodeMode, settled };
}
