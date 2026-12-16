/** Build reports (kept out of the public site): review list, coverage counts, stream path changes. */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ReviewEntry } from "../types.js";

type StreamIndex = Record<string, string[]>;

export function diffStreamIndex(prev: StreamIndex | null, next: StreamIndex) {
  const before = prev ?? {};
  const same = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);
  return {
    added: Object.keys(next).filter((k) => !(k in before)),
    removed: Object.keys(before).filter((k) => !(k in next)),
    changed: Object.keys(next).filter((k) => k in before && !same(before[k], next[k])),
  };
}

export function writeReports(dir: string, input: {
  review: ReviewEntry[];
  coverage: Record<string, unknown>;
  streamIndex: StreamIndex;
  previousStreamIndex: StreamIndex | null;
}) {
  mkdirSync(dir, { recursive: true });
  const write = (name: string, data: unknown) => writeFileSync(join(dir, name), JSON.stringify(data, null, 1));
  write("review.json", input.review);
  write("coverage.json", input.coverage);
  write("stream-changes.json", diffStreamIndex(input.previousStreamIndex, input.streamIndex));
}
