/** Hand-edited fixes, committed as overrides.json at the repo root. */
import { existsSync, readFileSync } from "node:fs";
import type { Kind } from "./types.js";

export interface Overrides {
  /** Use this TMDB title for this MX title, no questions asked. */
  force: Array<{ mxId: string; kind: Kind; tmdbId: number; evidence?: string }>;
  /** Never match this MX title to this TMDB title. */
  block: Array<{ mxId: string; tmdbId: number }>;
  /** MX titles to leave out entirely. */
  skip: string[];
  /** Shift a series' MX numbering before mapping episodes (keyed by MX show id). */
  episodeOffset: Record<string, { season?: number; episode?: number }>;
  /**
   * How to number a verified series' episodes (keyed by MX show id):
   * "as-is" trusts MX's numbering when TMDB only lists some episodes (stub entries);
   * "absolute" walks MX's episodes in order across TMDB's seasons (TMKOC, Sweet Strawberries).
   */
  episodeMode: Record<string, EpisodeMode>;
  /** MX titles checked and confirmed to have no TMDB entry: kept out of the review report. */
  settled: string[];
}

export type EpisodeMode = "as-is" | "absolute";

export const emptyOverrides = (): Overrides => ({ force: [], block: [], skip: [], episodeOffset: {}, episodeMode: {}, settled: [] });

export function loadOverrides(path: string): Overrides {
  if (!existsSync(path)) return emptyOverrides();
  return { ...emptyOverrides(), ...JSON.parse(readFileSync(path, "utf8")) };
}
