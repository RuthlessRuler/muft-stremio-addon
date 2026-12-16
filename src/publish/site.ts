/** Copies the install page and writes its real data files (status.json, catalog.json). */
import { cpSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { MxTitle, TitleMapping } from "../types.js";

export interface SiteInput {
  titles: MxTitle[];
  mappings: TitleMapping[];
  /** MX titles with at least one published stream. */
  publishedMxIds: Set<string>;
  buildTime: Date;
}

const DATA_FILES = new Set(["catalog.json", "status.json"]);

const hasPlayableVideo = (t: MxTitle) =>
  t.kind === "movie" ? Boolean(t.video && !t.video.drm) : (t.episodes ?? []).some((e) => !e.drm);

export function writeSite(outDir: string, siteDir: string, input: SiteInput) {
  cpSync(siteDir, outDir, { recursive: true, filter: (src) => !DATA_FILES.has(basename(src)) });

  const mapped = new Map(input.mappings.map((m) => [m.mxId, m]));
  const rows = input.titles.filter(hasPlayableVideo).map((t) => {
    const m = mapped.get(t.mxId);
    const ready = input.publishedMxIds.has(t.mxId);
    return [
      t.title,
      (ready ? m?.year : null) ?? t.year,
      t.kind === "series" ? "s" : "m",
      t.languages.join("|"),
      ready ? m?.imdbId ?? null : null,
      ready ? m?.tmdbId ?? null : null,
      ready ? 1 : 0,
    ] as const;
  });
  rows.sort((a, b) => a[0].localeCompare(b[0], "en", { sensitivity: "base" }));

  const status = {
    updated: input.buildTime.toISOString(),
    films: rows.filter((r) => r[2] === "m").length,
    series: rows.filter((r) => r[2] === "s").length,
    ready: rows.filter((r) => r[6] === 1).length,
    // What the page headlines: titles that actually play in Stremio/Nuvio.
    readyFilms: rows.filter((r) => r[2] === "m" && r[6] === 1).length,
    readySeries: rows.filter((r) => r[2] === "s" && r[6] === 1).length,
  };
  writeFileSync(join(outDir, "catalog.json"), JSON.stringify({ v: 2, items: rows }));
  writeFileSync(join(outDir, "status.json"), JSON.stringify(status, null, 1));
  return { films: status.films, series: status.series, ready: status.ready };
}
