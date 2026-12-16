/** Title and name normalization used by matching. */

const fold = (s: string) => s.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase();

/** Lowercase ASCII letters and digits only: "Re:Zero – Start" → "rezerostart". */
export function normTitle(s: string): string {
  return fold(s).replace(/[^a-z0-9]+/g, "");
}

const LANGS = "hindi|tamil|telugu|kannada|malayalam|bengali|marathi";
const LABEL_IN_PARENS = new RegExp(`\\s*\\((?:${LANGS})(?:\\s+dubbed)?\\)\\s*$`, "i");
const DUBBED_SUFFIX = new RegExp(`\\s+(?:(?:${LANGS})\\s+)?dubbed\\s*$`, "i");

/** Removes a trailing language label: "Varisu (Hindi)" → "Varisu", "X Hindi Dubbed" → "X". */
export function stripLangLabel(s: string): string {
  return s.replace(LABEL_IN_PARENS, "").replace(DUBBED_SUFFIX, "").trim();
}

const tokens = (s: string) => fold(s).split(/[^a-z0-9]+/).filter(Boolean);

/** At most one edit (insert, delete, substitute, or swap of neighbours) apart. */
function withinOneEdit(a: string, b: string): boolean {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  if (a.length === b.length) {
    if (a.slice(i + 1) === b.slice(i + 1)) return true; // substitution
    return a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2); // swap
  }
  const [s, l] = a.length < b.length ? [a, b] : [b, a];
  return s.slice(i) === l.slice(i + 1); // insertion/deletion
}

/** Words match exactly, or (both 5+ letters) with one typo: MX credits have many ("Venakt"/"Venkat"). */
const tokenMatch = (a: string, b: string) => a === b || (a.length >= 5 && b.length >= 5 && withinOneEdit(a, b));

/**
 * True when every token of the shorter name appears in the longer one ("Chella" ⊂ "Chella Ayyavu"),
 * or the names are identical once spaces and hyphens are removed ("Zhang Xue Ying" = "Zhang Xueying").
 * The squashed form must match exactly: short Korean names differ by one letter ("Ji-won"/"Ji-woo").
 */
export function nameMatch(a: string, b: string): boolean {
  const ta = tokens(a);
  const tb = tokens(b);
  if (!ta.length || !tb.length) return false;
  const sa = ta.join("");
  if (sa.length >= 6 && sa === tb.join("")) return true;
  const [short, long] = ta.length <= tb.length ? [ta, tb] : [tb, ta];
  return short.every((t) => long.some((u) => tokenMatch(t, u)));
}
