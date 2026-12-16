import { describe, expect, it } from "vitest";
import { mapEpisodes } from "../src/match/episodes.js";
import type { MxEpisode } from "../src/types.js";

const eps = (counts: Record<number, number>): MxEpisode[] =>
  Object.entries(counts).flatMap(([s, n]) =>
    Array.from({ length: n }, (_, i) => ({
      mxId: `s${s}e${i + 1}`, hls: `v/${s}/${i + 1}.m3u8`, drm: false, maxHeight: 1080, subtitleLangs: [],
      season: Number(s), episode: i + 1,
    })));
const tmdb = (counts: Record<number, number>) =>
  Object.entries(counts).map(([s, n]) => ({ season: Number(s), episodeCount: n }));

describe("mapEpisodes", () => {
  it("maps by sequence when structures agree", () => {
    const r = mapEpisodes(eps({ 1: 12, 2: 10 }), tmdb({ 1: 12, 2: 10 }));
    if (!("map" in r)) throw new Error(r.review);
    expect(r.map.size).toBe(22);
    expect(r.map.get("2:1")?.mxId).toBe("s2e1");
    expect(r.map.get("1:12")?.mxId).toBe("s1e12");
  });

  it("allows MX to have fewer episodes than TMDB in a season", () => {
    const r = mapEpisodes(eps({ 1: 8 }), tmdb({ 1: 10 }));
    expect("map" in r && r.map.get("1:8")?.mxId).toBe("s1e8");
  });

  it("allows MX to lack TMDB's newer seasons", () => {
    const r = mapEpisodes(eps({ 1: 12 }), tmdb({ 1: 12, 2: 10 }));
    expect("map" in r && r.map.size).toBe(12);
  });

  it("maps by absolute order when one MX season equals two TMDB seasons", () => {
    const r = mapEpisodes(eps({ 1: 24 }), tmdb({ 1: 12, 2: 12 }));
    if (!("map" in r)) throw new Error(r.review);
    expect(r.map.get("2:1")?.mxId).toBe("s1e13");
    expect(r.map.get("1:12")?.mxId).toBe("s1e12");
  });

  it("sends mismatched structures to review", () => {
    const r = mapEpisodes(eps({ 1: 15 }), tmdb({ 1: 12, 2: 12 }));
    expect(r).toEqual({ review: "MX 1:15 vs TMDB 1:12, 2:12" });
  });

  describe("partial mapping when only some seasons line up", () => {
    it("publishes the matching season and skips one TMDB doesn't have (Fights Break Sphere)", () => {
      const r = mapEpisodes(eps({ 1: 45, 2: 34 }), tmdb({ 1: 45 }));
      if (!("map" in r)) throw new Error(r.review);
      expect(r.map.size).toBe(45);
      expect(r.map.get("1:45")?.mxId).toBe("s1e45");
      expect(r.skipped).toBe("S2 (MX 34 vs TMDB 0)");
    });

    it("publishes seasons with identical counts and skips the rest (My Hero Academia)", () => {
      const r = mapEpisodes(eps({ 1: 13, 2: 25, 3: 25, 4: 27 }), tmdb({ 1: 13, 2: 25, 3: 25, 4: 25, 5: 25 }));
      if (!("map" in r)) throw new Error(r.review);
      expect(r.map.size).toBe(63);
      expect(r.map.has("4:1")).toBe(false);
      expect(r.skipped).toBe("S4 (MX 27 vs TMDB 25)");
    });

    it("skips a season where MX has more episodes than TMDB (Dr. Romantic S1)", () => {
      const r = mapEpisodes(eps({ 1: 21, 2: 16 }), tmdb({ 1: 20, 2: 16, 3: 16 }));
      if (!("map" in r)) throw new Error(r.review);
      expect([...r.map.keys()].every((k) => k.startsWith("2:"))).toBe(true);
    });

    it("still sends a show to review when no season lines up (Snowfall)", () => {
      expect("review" in mapEpisodes(eps({ 1: 24 }), tmdb({ 1: 10, 2: 10, 3: 10, 4: 10, 5: 10, 6: 10 }))).toBe(true);
    });
  });

  it("sends a show with no TMDB seasons to review", () => {
    expect("review" in mapEpisodes(eps({ 1: 3 }), [])).toBe(true);
  });

  it("applies an episode offset from overrides", () => {
    const r = mapEpisodes(eps({ 2: 10 }), tmdb({ 1: 10 }), { season: -1 });
    expect("map" in r && r.map.get("1:1")?.mxId).toBe("s2e1");
  });

  describe("verified episode modes", () => {
    it("as-is keeps MX numbering when TMDB lists fewer episodes (stub entry)", () => {
      const r = mapEpisodes(eps({ 1: 5 }), tmdb({ 1: 1 }), {}, "as-is");
      expect("map" in r && [...r.map.keys()]).toEqual(["1:1", "1:2", "1:3", "1:4", "1:5"]);
    });

    it("absolute walks MX in order across TMDB seasons (TMKOC: 100-episode MX seasons, one TMDB season)", () => {
      const r = mapEpisodes(eps({ 1: 3, 2: 3 }), tmdb({ 1: 4886 }), {}, "absolute");
      expect("map" in r && r.map.get("1:4")?.mxId).toBe("s2e1");
      expect("map" in r && r.map.size).toBe(6);
    });

    it("absolute splits one MX season over TMDB seasons (Sweet Strawberries)", () => {
      const r = mapEpisodes(eps({ 1: 20 }), tmdb({ 1: 10, 2: 10 }), {}, "absolute");
      expect("map" in r && r.map.get("2:1")?.mxId).toBe("s1e11");
    });

    it("absolute leaves MX episodes beyond TMDB's total unpublished", () => {
      const r = mapEpisodes(eps({ 1: 5 }), tmdb({ 1: 3 }), {}, "absolute");
      expect("map" in r && r.map.size).toBe(3);
    });
  });
});
