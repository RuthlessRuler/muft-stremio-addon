/** Evidence rules for accepting a TMDB candidate as the match for an MX title. */
import { MIN_FACTS, MIN_SHARED_ACTORS, RUNTIME_TOLERANCE, YEAR_TOLERANCE } from "../config.js";
import type { Candidate, MxTitle } from "../types.js";
import { nameMatch, normTitle, stripLangLabel } from "./normalize.js";

export type { Candidate } from "../types.js";

export interface Checks {
  type: boolean;
  year: boolean;
  title: boolean;
  director: boolean;
  cast: boolean;
  runtime: boolean;
  /** Series: same total number of episodes (3+). */
  episodes: boolean;
  /** MX's lead actors are among TMDB's top-billed cast. */
  leads: boolean;
}

export interface VerifyResult {
  pass: boolean;
  checks: Checks;
}

const TOP_BILLED = 5;
const MIN_EPISODES_AS_EVIDENCE = 3;

export function verify(mx: MxTitle, c: Candidate): VerifyResult {
  const type = mx.kind === c.kind;

  const mxTitle = normTitle(stripLangLabel(mx.title));
  const title = [c.title, ...c.altTitles].some((t) => normTitle(stripLangLabel(t)) === mxTitle && mxTitle !== "");

  const director = mx.directors.some((d) => c.directors.some((cd) => nameMatch(d, cd)));

  const sharedActors = mx.actors.filter((a) => c.cast.some((ca) => nameMatch(a, ca))).length;
  const neededActors = Math.min(MIN_SHARED_ACTORS, mx.actors.length);
  const cast = neededActors > 0 && sharedActors >= neededActors;

  const topBilled = c.cast.slice(0, TOP_BILLED);
  const mxLeads = mx.actors.slice(0, 2);
  const leads = mxLeads.length > 0 && mxLeads.every((a) => topBilled.some((ca) => nameMatch(a, ca)));

  const runtime =
    mx.kind === "movie" && mx.runtimeSec !== null && c.runtimeSec !== null &&
    Math.abs(mx.runtimeSec - c.runtimeSec) / mx.runtimeSec <= RUNTIME_TOLERANCE;

  const mxEpisodes = mx.episodes?.length ?? 0;
  const tmdbEpisodes = (c.episodeCounts ?? []).reduce((n, x) => n + x, 0);
  const episodes = mx.kind === "series" && mxEpisodes >= MIN_EPISODES_AS_EVIDENCE && mxEpisodes === tmdbEpisodes;

  // Year: within ±1. If MX is later by more (dub release dates) or unknown, demand director + 2 actors.
  const strongCredits = director && sharedActors >= MIN_SHARED_ACTORS;
  let year: boolean;
  if (mx.year === null || c.year === null) year = strongCredits;
  else if (Math.abs(mx.year - c.year) <= YEAR_TOLERANCE) year = true;
  else year = mx.year > c.year && strongCredits;

  // A renamed title from a different year (typical Hindi dub) must share the director and both
  // top-billed leads: supporting actors recur across dozens of films and proved misleading.
  const renamedDifferentYear = !title && mx.year !== null && c.year !== null && mx.year !== c.year;
  const dubGate = !renamedDifferentYear || (director && leads);

  const facts = [title, director, cast, runtime, episodes].filter(Boolean).length;
  const checks = { type, year, title, director, cast, runtime, episodes, leads };
  return { pass: type && year && dubGate && facts >= MIN_FACTS, checks };
}
