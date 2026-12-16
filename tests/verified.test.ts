import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { emptyOverrides } from "../src/overrides.js";
import { applyVerified, loadVerified, type VerifiedEntry } from "../src/verified.js";

const entry = (o: Partial<VerifiedEntry>): VerifiedEntry => ({
  mxId: "m1", mxTitle: "X", kind: "movie", tmdbId: 1, verdict: "same",
  evidence: "Wikipedia names it as the Hindi dub.", url: "https://example.org", checkedAt: "2026-11-30", ...o,
});

describe("verified mappings", () => {
  it("turns a confirmed match into a forced mapping marked verified-external", () => {
    const o = applyVerified(emptyOverrides(), [entry({ mxId: "hd", tmdbId: 594767 })]);
    expect(o.force).toEqual([{ mxId: "hd", kind: "movie", tmdbId: 594767, evidence: "verified-external" }]);
  });

  it("blocks a refuted match and maps to the real original when known", () => {
    const o = applyVerified(emptyOverrides(), [
      entry({ mxId: "rb", tmdbId: 74880, verdict: "different", correctTmdbId: 170596 }),
      entry({ mxId: "mm", tmdbId: 999, verdict: "different", correctTmdbId: null }),
    ]);
    expect(o.block).toEqual([{ mxId: "rb", tmdbId: 74880 }, { mxId: "mm", tmdbId: 999 }]);
    expect(o.force).toEqual([{ mxId: "rb", kind: "movie", tmdbId: 170596, evidence: "verified-external" }]);
  });

  it("keeps a confirmed title out of the addon when its episodes can't be mapped", () => {
    const o = applyVerified(emptyOverrides(), [entry({ mxId: "tq", kind: "series", tmdbId: 88030, publish: false })]);
    expect(o.skip).toEqual(["tq"]);
    expect(o.force).toEqual([]);
  });

  it("leaves unsure entries alone", () => {
    const o = applyVerified(emptyOverrides(), [entry({ verdict: "unsure" })]);
    expect(o).toEqual(emptyOverrides());
  });

  it("lets hand-written overrides win", () => {
    const manual = { ...emptyOverrides(), force: [{ mxId: "m1", kind: "movie" as const, tmdbId: 5 }], skip: ["m2"] };
    const o = applyVerified(manual, [entry({ mxId: "m1", tmdbId: 1 }), entry({ mxId: "m2", tmdbId: 2 })]);
    expect(o.force).toEqual([{ mxId: "m1", kind: "movie", tmdbId: 5 }]);
  });

  it("reads an empty list when the file is missing", () => {
    expect(loadVerified(join(mkdtempSync(join(tmpdir(), "v-")), "none.json"))).toEqual([]);
  });

  it("reads entries from the file", () => {
    const p = join(mkdtempSync(join(tmpdir(), "v-")), "verified.json");
    writeFileSync(p, JSON.stringify([entry({})]));
    expect(loadVerified(p)).toHaveLength(1);
  });

  it("passes an episode offset and episode mode through", () => {
    const o = applyVerified(emptyOverrides(), [
      entry({ mxId: "tyb", kind: "series", tmdbId: 30984, episodeOffset: { season: 1 } }),
      entry({ mxId: "tk", kind: "series", tmdbId: 8630, episodes: "absolute" }),
    ]);
    expect(o.episodeOffset).toEqual({ tyb: { season: 1 } });
    expect(o.episodeMode).toEqual({ tk: "absolute" });
  });

  it("settles not-on-tmdb titles without mapping or skipping them", () => {
    const o = applyVerified(emptyOverrides(), [entry({ mxId: "hari", tmdbId: null, verdict: "not-on-tmdb" })]);
    expect(o.force).toEqual([]);
    expect(o.skip).toEqual([]);
    expect(o.settled).toEqual(["hari"]);
  });

  it("keeps blocking a refuted TMDB id named on a not-on-tmdb entry (Bhagmati Returns)", () => {
    const o = applyVerified(emptyOverrides(), [entry({ mxId: "br", tmdbId: 903142, verdict: "not-on-tmdb" })]);
    expect(o.block).toEqual([{ mxId: "br", tmdbId: 903142 }]);
  });
});
