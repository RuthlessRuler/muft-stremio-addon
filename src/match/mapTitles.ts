/**
 * Maps MX titles to TMDB (and IMDb):
 * overrides → prior mapping → JustWatch deep link → verified candidates.
 * Anything uncertain goes to review; a wrong match is worse than none.
 */
import { DUB_WINDOW_YEARS, MAX_CREDIT_CANDIDATES, MIN_SHARED_ACTORS, YEAR_TOLERANCE } from "../config.js";
import { inRefreshBucket } from "../mx/scrape.js";
import type { Overrides } from "../overrides.js";
import type { ImdbSuggestion } from "../sources/imdbSuggest.js";
import type { JustWatchTitle } from "../sources/justwatch.js";
import type { Tmdb } from "../sources/tmdb.js";
import type { Candidate, MxTitle, ReviewEntry, TitleMapping } from "../types.js";
import { nameMatch, normTitle, stripLangLabel } from "./normalize.js";
import { verify, type Checks } from "./verify.js";

export interface Sources {
  /** Every JustWatch title on MX Player (fetched once per build). */
  justWatch: JustWatchTitle[];
  seoResolve(path: string): Promise<{ type: string; id: string; showId: string | null } | null>;
  tmdb: Pick<Tmdb, "candidate" | "search" | "findByImdb" | "personCredits">;
  imdbSuggest(query: string): Promise<ImdbSuggestion[]>;
}

const FACT_ORDER: Array<keyof Checks> = ["title", "director", "cast", "runtime", "episodes"];
const MAX_REVIEW_CANDIDATES = 5;

/** A title that ended in review, remembered so it isn't re-matched on every build. */
export interface Attempt extends ReviewEntry {
  mxTitle: string;
  mxYear: number | null;
  /** When the attempt was made (ISO time). */
  at: string;
}

export interface MapOptions {
  /** Failures remembered from earlier builds. */
  attempts?: Attempt[];
  now?: Date;
}

export async function mapTitles(
  titles: MxTitle[],
  prior: TitleMapping[],
  src: Sources,
  overrides: Overrides,
  log: (msg: string) => void = () => {},
  opts: MapOptions = {},
): Promise<{ mappings: TitleMapping[]; review: ReviewEntry[]; attempts: Attempt[] }> {
  const now = opts.now ?? new Date();
  const skip = new Set(overrides.skip);
  const blocked = new Set(overrides.block.map((b) => `${b.mxId}:${b.tmdbId}`));
  const forced = new Map(overrides.force.map((f) => [f.mxId, f]));
  const priorById = new Map(prior.map((p) => [p.mxId, p]));
  const attemptById = new Map((opts.attempts ?? []).map((a) => [a.mxId, a]));
  const isBlocked = (mxId: string, tmdbId: number) => blocked.has(`${mxId}:${tmdbId}`);

  const mappings: TitleMapping[] = [];
  const review: ReviewEntry[] = [];
  const carried: Attempt[] = [];
  const todo: MxTitle[] = [];

  for (const t of titles) {
    if (skip.has(t.mxId)) continue;
    const p = priorById.get(t.mxId);
    const a = attemptById.get(t.mxId);
    if (!forced.has(t.mxId) && p && p.mxTitle === t.title && p.mxYear === t.year && !isBlocked(t.mxId, p.tmdbId)) {
      mappings.push(p);
    } else if (
      !forced.has(t.mxId) && a && !a.reason.startsWith("error") &&
      a.mxTitle === t.title && a.mxYear === t.year && !inRefreshBucket(t.mxId, now)
    ) {
      // Failed recently and nothing changed: keep it in review; retried in its refresh week (every 4 builds).
      carried.push(a);
      const { mxTitle: _t, mxYear: _y, at: _a, ...entry } = a;
      review.push(entry);
    } else {
      todo.push(t);
    }
  }

  const deepLinks = todo.length ? await resolveDeepLinks(src, new Set(mappings.map((m) => m.tmdbId))) : new Map();

  for (const [i, t] of todo.entries()) {
    if (i % 50 === 0) log(`matching ${i}/${todo.length}`);
    try {
      const f = forced.get(t.mxId);
      if (f) {
        mappings.push(toMapping(t, await src.tmdb.candidate(f.kind, f.tmdbId), f.evidence ?? "override"));
        continue;
      }
      const jw = deepLinks.get(t.mxId);
      if (jw && jw.kind === t.kind && jw.tmdbId && !isBlocked(t.mxId, jw.tmdbId)) {
        mappings.push(toMapping(t, await src.tmdb.candidate(t.kind, jw.tmdbId), "justwatch-link"));
        continue;
      }
      const outcome = await matchByEvidence(t, src, (id) => isBlocked(t.mxId, id));
      if ("mapping" in outcome) mappings.push(outcome.mapping);
      else review.push(outcome.review);
    } catch (e) {
      review.push({ mxId: t.mxId, title: t.title, reason: `error: ${(e as Error).message}`, candidates: [] });
    }
  }

  const result = removeCollisions(mappings, review, titles, new Set(forced.keys()));

  // Remember this build's failures (not errors, which are retried next time).
  const byMx = new Map(titles.map((t) => [t.mxId, t]));
  const carriedIds = new Set(carried.map((a) => a.mxId));
  const fresh: Attempt[] = result.review
    .filter((r) => !carriedIds.has(r.mxId) && !r.reason.startsWith("error") && byMx.has(r.mxId))
    .map((r) => ({ ...r, mxTitle: byMx.get(r.mxId)!.title, mxYear: byMx.get(r.mxId)!.year, at: now.toISOString() }));
  return { ...result, attempts: [...carried, ...fresh] };
}

/** JustWatch deep links → MX id. Skips JustWatch titles whose TMDB id is already mapped. */
async function resolveDeepLinks(src: Sources, alreadyMapped: Set<number>) {
  const byMxId = new Map<string, JustWatchTitle>();
  for (const jw of src.justWatch) {
    if (!jw.tmdbId || alreadyMapped.has(jw.tmdbId)) continue;
    for (const url of jw.mxUrls) {
      const path = new URL(url).pathname;
      if (path === "/" || path === "") continue;
      const r = await src.seoResolve(path).catch(() => null);
      const mxId = r ? (r.type === "episode" || r.type === "season" ? r.showId : r.id) : null;
      if (mxId) {
        byMxId.set(mxId, jw);
        break;
      }
    }
  }
  return byMxId;
}

function toMapping(t: MxTitle, c: Candidate, evidence: string): TitleMapping {
  return { mxId: t.mxId, kind: t.kind, tmdbId: c.tmdbId, imdbId: c.imdbId, evidence, year: c.year, mxTitle: t.title, mxYear: t.year };
}

type Outcome = { mapping: TitleMapping } | { review: ReviewEntry };

async function matchByEvidence(t: MxTitle, src: Sources, blocked: (id: number) => boolean): Promise<Outcome> {
  const tried = new Map<number, { c: Candidate; checks: Checks; pass: boolean }>();

  async function tryIds(ids: number[]) {
    for (const id of ids) {
      if (tried.has(id) || blocked(id)) continue;
      let c = await src.tmdb.candidate(t.kind, id).catch(() => null);
      if (!c) continue;
      if (!c.cast.length && c.imdbId) c = await withImdbLeads(c, src);
      tried.set(id, { c, ...verify(t, c) });
    }
    return [...tried.values()].filter((x) => x.pass);
  }

  let passed = await tryIds(await titleCandidates(t, src));
  if (passed.length === 0 && t.year !== null) passed = await tryIds(await creditCandidates(t, src));

  if (passed.length === 1) {
    const { c, checks } = passed[0];
    const facts = FACT_ORDER.filter((k) => checks[k]).join(",");
    return { mapping: toMapping(t, c, `verified:${facts}`) };
  }
  const shown = (passed.length > 1 ? passed : [...tried.values()]).slice(0, MAX_REVIEW_CANDIDATES);
  return {
    review: {
      mxId: t.mxId, title: t.title, reason: passed.length > 1 ? "ambiguous" : "no-match",
      candidates: shown.map(({ c, checks }) => ({ tmdbId: c.tmdbId, title: c.title, year: c.year, checks: { ...checks } })),
    },
  };
}

/** Candidates from title lookups: JustWatch by title, TMDB search, IMDb suggestions. */
async function titleCandidates(t: MxTitle, src: Sources): Promise<number[]> {
  const query = stripLangLabel(t.title);
  const key = normTitle(query);
  const ids: number[] = [];

  for (const jw of src.justWatch) {
    if (jw.tmdbId && jw.kind === t.kind && normTitle(stripLangLabel(jw.title)) === key) ids.push(jw.tmdbId);
  }
  let found = await src.tmdb.search(t.kind, query, t.year);
  if (!found.length && t.year !== null) found = await src.tmdb.search(t.kind, query);
  ids.push(...found.slice(0, 5));

  for (const s of (await src.imdbSuggest(query)).slice(0, 5)) {
    if (s.kind !== t.kind) continue;
    if (t.year !== null && s.year !== null && Math.abs(s.year - t.year) > YEAR_TOLERANCE + 1) continue;
    const hit = await src.tmdb.findByImdb(s.imdbId);
    if (hit && hit.kind === t.kind) ids.push(hit.tmdbId);
  }
  return [...new Set(ids)];
}

/** TMDB often has no cast for Indian web series; IMDb's suggestion data lists the two leads. */
async function withImdbLeads(c: Candidate, src: Sources): Promise<Candidate> {
  const hit = (await src.imdbSuggest(c.title).catch(() => [])).find((s) => s.imdbId === c.imdbId);
  const stars = hit?.stars.split(",").map((s) => s.trim()).filter(Boolean) ?? [];
  return stars.length ? { ...c, cast: stars } : c;
}

/**
 * Candidates from the director's and lead actors' credits (renamed dubs). Dubs are often listed
 * with the dub's year, years after the original, so look back DUB_WINDOW_YEARS.
 */
async function creditCandidates(t: MxTitle, src: Sources): Promise<number[]> {
  const year = t.year!;
  const people = [...t.directors.slice(0, 2), ...t.actors.slice(0, 3)];
  const ids: number[] = [];
  for (const name of people) {
    ids.push(...(await src.tmdb.personCredits(name, t.kind, year - DUB_WINDOW_YEARS, year + YEAR_TOLERANCE)));
  }
  return [...new Set(ids)].slice(0, MAX_CREDIT_CANDIDATES);
}

/** Several MX titles on one TMDB title are allowed only as language versions. */
function removeCollisions(mappings: TitleMapping[], review: ReviewEntry[], titles: MxTitle[], forced: Set<string>) {
  const byMx = new Map(titles.map((t) => [t.mxId, t]));
  const groups = new Map<string, TitleMapping[]>();
  for (const m of mappings) {
    const k = `${m.kind}:${m.tmdbId}`;
    groups.set(k, [...(groups.get(k) ?? []), m]);
  }
  const drop = new Set<string>();
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const members = group.map((m) => byMx.get(m.mxId)!).filter(Boolean);
    if (isLanguageVariantGroup(members)) continue;
    for (const m of group) if (!forced.has(m.mxId)) drop.add(m.mxId);
  }
  for (const id of drop) {
    review.push({ mxId: id, title: byMx.get(id)?.title ?? "", reason: "collision", candidates: [] });
  }
  return { mappings: mappings.filter((m) => !drop.has(m.mxId)), review };
}

/**
 * Every pair must be language versions of one film:
 * - same title after removing language labels, with director + shared actors; or
 * - a different (renamed) title, e.g. "Bigil"/"Whistle", with director + at least 2 shared actors,
 *   unless one title starts with the other (sequels "X 2", spin-offs "X Specials").
 */
function isLanguageVariantGroup(members: MxTitle[]): boolean {
  for (let i = 0; i < members.length; i++) {
    for (let j = i + 1; j < members.length; j++) {
      if (!areLanguageVersions(members[i], members[j])) return false;
    }
  }
  return true;
}

function areLanguageVersions(a: MxTitle, b: MxTitle): boolean {
  const ta = normTitle(stripLangLabel(a.title));
  const tb = normTitle(stripLangLabel(b.title));
  if (ta === tb) return creditsAgree(a, b, Math.min(MIN_SHARED_ACTORS, a.actors.length, b.actors.length));
  if (ta.startsWith(tb) || tb.startsWith(ta)) return false;
  return creditsAgree(a, b, MIN_SHARED_ACTORS);
}

function creditsAgree(a: MxTitle, b: MxTitle, neededActors: number): boolean {
  const director = a.directors.some((d) => b.directors.some((e) => nameMatch(d, e)));
  const shared = a.actors.filter((x) => b.actors.some((y) => nameMatch(x, y))).length;
  return director && neededActors > 0 && shared >= neededActors;
}
