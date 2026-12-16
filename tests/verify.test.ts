import { describe, expect, it } from "vitest";
import { nameMatch, normTitle, stripLangLabel } from "../src/match/normalize.js";
import { verify } from "../src/match/verify.js";
import type { Candidate, MxTitle } from "../src/types.js";

const mx = (o: Partial<MxTitle>): MxTitle => ({
  mxId: "m1", kind: "movie", title: "X", year: 2020, runtimeSec: null, languages: [],
  directors: [], actors: [], publisher: null, webUrl: "", ...o,
});
const cand = (o: Partial<Candidate>): Candidate => ({
  tmdbId: 1, kind: "movie", title: "Y", altTitles: [], year: 2020, runtimeSec: null,
  directors: [], cast: [], imdbId: null, ...o,
});

describe("normalize", () => {
  it("strips language labels", () => {
    expect(stripLangLabel("Varisu (Hindi)")).toBe("Varisu");
    expect(stripLangLabel("Yevadu 2 (Hindi Dubbed)")).toBe("Yevadu 2");
    expect(stripLangLabel("V (Telugu)")).toBe("V");
    expect(stripLangLabel("Thalaivaa The Leader Hindi Dubbed")).toBe("Thalaivaa The Leader");
    expect(stripLangLabel("Drishyam 2")).toBe("Drishyam 2");
  });

  it("normalizes titles to lowercase alphanumerics", () => {
    expect(normTitle("Re:Zero – Starting Life")).toBe("rezerostartinglife");
    expect(normTitle("Pokémon")).toBe("pokemon");
  });

  it("matches a name contained in a longer one", () => {
    expect(nameMatch("Chella", "Chella Ayyavu")).toBe(true);
    expect(nameMatch("Chella Ayyavu", "Chella")).toBe(true);
    expect(nameMatch("Regina Cassandra", "regina  cassandra")).toBe(true);
    expect(nameMatch("Thalapathy Vijay", "Joseph Vijay")).toBe(false);
    expect(nameMatch("", "Anyone")).toBe(false);
  });

  it("matches names that differ only in spacing or hyphens", () => {
    expect(nameMatch("Zhang Xue Ying", "Zhang Xueying")).toBe(true);
    expect(nameMatch("Koo Hye Sun", "Koo Hye-sun")).toBe(true);
    expect(nameMatch("Kim Ji Won", "Kim Ji-woo")).toBe(false);
    expect(nameMatch("Lee Min Ho", "Lee Min-hyuk")).toBe(false);
  });

  it("tolerates one typo in names of five or more letters", () => {
    expect(nameMatch("Venakt Prabhu", "Venkat Prabhu")).toBe(true);
    expect(nameMatch("Arvind Swamy", "Arvind Swami")).toBe(true);
    expect(nameMatch("Naga Chaitanya", "Naga Chaitanya Akkineni")).toBe(true);
    expect(nameMatch("Ravi Teja", "Rani Teja")).toBe(false);
    expect(nameMatch("Arvind Swamy", "Arvind Sharma")).toBe(false);
  });
});

describe("verify", () => {
  const singham = mx({
    title: "The Fighter Man Singham 2", year: 2018, directors: ["Chella Ayyavu"],
    actors: ["Vishnu Vishal", "Regina Cassandra", "P. Ravi Shankar", "Anandaraj"],
  });

  it("matches the renamed dub via director and cast", () => {
    const r = verify(singham, cand({
      title: "Silukkuvarupatti Singam", year: 2018, directors: ["Chella"],
      cast: ["Vishnu Vishal", "Regena Cassandrra", "Regina Cassandra", "Oviya"],
    }));
    expect(r.pass).toBe(true);
    expect(r.checks).toMatchObject({ type: true, year: true, title: false, director: true, cast: true });
  });

  it("exact title plus year alone is not enough", () => {
    const r = verify(mx({ title: "Varisu", year: 2023 }), cand({ title: "Varisu", year: 2023 }));
    expect(r.pass).toBe(false);
    expect(r.checks.title).toBe(true);
  });

  it("exact title plus cast passes", () => {
    const r = verify(
      mx({ title: "Varisu (Hindi)", year: 2023, actors: ["Thalapathy Vijay", "Rashmika Mandanna", "Shaam"] }),
      cand({ title: "Varisu", year: 2023, cast: ["Rashmika Mandanna", "Shaam", "Joseph Vijay"] }),
    );
    expect(r.pass).toBe(true);
  });

  it("matches the title against alternative titles", () => {
    const r = verify(
      mx({ title: "Bahubali The Beginning", actors: ["Prabhas", "Rana Daggubati"] }),
      cand({ title: "Baahubali: The Beginning", altTitles: ["Bahubali: The Beginning"], cast: ["Prabhas", "Rana Daggubati"] }),
    );
    expect(r.checks.title).toBe(true);
  });

  it("rejects the wrong type", () => {
    const r = verify(
      mx({ kind: "series", title: "Campus Diaries", directors: ["Prem Mistry"], actors: ["Harsh Beniwal", "Saloni Gaur"] }),
      cand({ kind: "movie", title: "Campus Diaries", directors: ["Prem Mistry"], cast: ["Harsh Beniwal", "Saloni Gaur"] }),
    );
    expect(r.pass).toBe(false);
    expect(r.checks.type).toBe(false);
  });

  it("year off by 2 fails unless director and two actors match", () => {
    const base = { title: "Kaadan", actors: ["Rana Daggubati", "Vishnu Vishal"], directors: ["Prabhu Solomon"] };
    expect(verify(mx({ ...base, year: 2021 }), cand({ title: "Kaadan", year: 2019, cast: ["Rana Daggubati", "Vishnu Vishal"] })).pass).toBe(false);
    expect(verify(mx({ ...base, year: 2021 }), cand({ title: "Kaadan", year: 2019, directors: ["Prabhu Solomon"], cast: ["Rana Daggubati", "Vishnu Vishal"] })).pass).toBe(true);
  });

  it("MX earlier than TMDB by more than a year always fails", () => {
    const r = verify(
      mx({ title: "A", year: 2015, directors: ["D"], actors: ["P Q", "R S"] }),
      cand({ title: "A", year: 2019, directors: ["D"], cast: ["P Q", "R S"] }),
    );
    expect(r.pass).toBe(false);
  });

  it("runtime within 7% counts as a fact", () => {
    const m = mx({ title: "Varisu", runtimeSec: 10146 });
    expect(verify(m, cand({ title: "Varisu", runtimeSec: 9436 })).checks.runtime).toBe(true);
    expect(verify(m, cand({ title: "Varisu", runtimeSec: 9435 })).checks.runtime).toBe(false);
    expect(verify(m, cand({ title: "Varisu", runtimeSec: 9436 })).pass).toBe(true);
  });

  it("runtime is not used for series", () => {
    const r = verify(mx({ kind: "series", runtimeSec: 1000 }), cand({ kind: "series", runtimeSec: 1000 }));
    expect(r.checks.runtime).toBe(false);
  });

  it("a single listed actor needs only one cast match", () => {
    const r = verify(mx({ title: "Solo", actors: ["Dulquer Salmaan"] }), cand({ title: "Solo", cast: ["Dulquer Salmaan", "Neha Sharma"] }));
    expect(r.checks.cast).toBe(true);
    expect(r.pass).toBe(true);
  });

  describe("renamed title with a different year (Hindi dubs)", () => {
    const rowdyBadshah = mx({
      title: "Rowdy Badshah", year: 2013, directors: ["Srinu Vaitla"],
      actors: ["N.T. Rama Rao Jr.", "Kajal Aggarwal", "Brahmanandam", "Prakash Raj", "Nassar"],
    });

    it("rejects a film sharing only supporting actors", () => {
      const businessman = cand({
        title: "Businessman", year: 2012, directors: ["Srinu Vaitla"],
        cast: ["Mahesh Babu", "Kajal Aggarwal", "Prakash Raj", "Nassar", "Sayaji Shinde", "Brahmanandam"],
      });
      expect(verify(rowdyBadshah, businessman).pass).toBe(false);
    });

    it("accepts when the director and both leads are top-billed", () => {
      const policewala = mx({ title: "Policewala Gunda 4", year: 2018, directors: ["Suraj"], actors: ["Arjun Sarja", "Meera"] });
      const marudhamalai = cand({ title: "Marudhamalai", year: 2007, directors: ["Suraj"], cast: ["Arjun Sarja", "Vadivelu", "Meera Chopra", "Raghuvaran"] });
      expect(verify(policewala, marudhamalai).pass).toBe(true);
    });

    it("rejects when a lead is only billed below the top five", () => {
      const m = mx({ title: "Renamed", year: 2020, directors: ["D"], actors: ["Lead One", "Lead Two"] });
      const c = cand({ title: "Original", year: 2015, directors: ["D"], cast: ["Lead One", "A", "B", "C", "E", "Lead Two"] });
      expect(verify(m, c).pass).toBe(false);
    });

    it("leaves same-title matches with a one-year gap alone", () => {
      const r = verify(mx({ title: "B.A. Pass", year: 2013, directors: ["Ajay Bahl"], actors: ["Shilpa Shukla", "Shadab Kamal"] }),
        cand({ title: "B.A. Pass", year: 2012, directors: ["Ajay Bahl"], cast: ["Shadab Kamal", "Shilpa Shukla"] }));
      expect(r.pass).toBe(true);
    });
  });

  describe("episode count as evidence for series", () => {
    const eps = (counts: number[]) => counts.flatMap((n, s) => Array.from({ length: n }, (_, e) => ({
      mxId: `${s}-${e}`, hls: "h", drm: false, maxHeight: null, subtitleLangs: [], season: s + 1, episode: e + 1,
    })));

    it("counts a matching episode total as a fact", () => {
      const r = verify(mx({ kind: "series", title: "Peacock In Wonderland", episodes: eps([40]), actors: ["Zhou Jun Wei"] }),
        cand({ kind: "series", title: "Peacock in Wonderland", episodeCounts: [40], cast: ["Jacky Zhou"] }));
      expect(r.checks.episodes).toBe(true);
      expect(r.pass).toBe(true);
    });

    it("does not count a different total", () => {
      const r = verify(mx({ kind: "series", title: "Talaq", episodes: eps([4]) }), cand({ kind: "series", title: "Talaq", episodeCounts: [6, 5] }));
      expect(r.checks.episodes).toBe(false);
    });

    it("needs more than a couple of episodes to count", () => {
      const r = verify(mx({ kind: "series", title: "Tiny", episodes: eps([2]) }), cand({ kind: "series", title: "Tiny", episodeCounts: [2] }));
      expect(r.checks.episodes).toBe(false);
    });
  });

  it("an unknown year needs director and two actors", () => {
    const m = mx({ title: "A", year: null, directors: ["D E"], actors: ["P Q", "R S"] });
    expect(verify(m, cand({ title: "A", cast: ["P Q", "R S"] })).pass).toBe(false);
    expect(verify(m, cand({ title: "A", directors: ["D E"], cast: ["P Q", "R S"] })).pass).toBe(true);
  });
});
