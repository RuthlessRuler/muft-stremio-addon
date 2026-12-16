/**
 * Checks that MX Player's API and CDN are reachable from this machine
 * (run on a GitHub Actions runner before relying on scheduled builds).
 * Exit code 1 if any check fails.
 */
import { randomUUID } from "node:crypto";
import { CDN_BASE, MX_API, MX_PARAMS, MX_SEO } from "../src/config.js";
import { createHttp } from "../src/http.js";
import { mxProxyFetch, proxyLabel } from "../src/proxy.js";

// Fail fast: the build's client waits out firewall blocks (5 min, 3 times) and slow answers (60 s);
// here a block or a stall is the answer we're looking for.
// MUFT_MX_PROXY: check MX's API through the same proxy the build would use.
const http = createHttp({ maxAttempts: 2, maxBlockedRetries: 0, timeoutMs: 20_000, fetchFor: mxProxyFetch(process.env.MUFT_MX_PROXY) });
console.log(`MX API: ${proxyLabel(process.env.MUFT_MX_PROXY)}`);
const params = new URLSearchParams(MX_PARAMS(randomUUID()));
const q = (extra: Record<string, string>) => `${new URLSearchParams(extra)}&${params}`;

type Json = Record<string, any>;
const checks: Array<[string, () => Promise<string | true>]> = [
  ["browse", async () => {
    const d = await http.getJson<Json>(`${MX_API}/detail/browseItem?${q({ type: "1", pageSize: "1", pageNum: "0", isCustomized: "true" })}`);
    return d.totalCount > 1000 || `totalCount=${d.totalCount}`;
  }],
  ["episode detail", async () => {
    const d = await http.getJson<Json>(`${MX_API}/detail/video?${q({ type: "episode", id: "af9253e77227d4cf1259a4604ff227dc" })}`);
    return Boolean(d.stream?.hls?.high) || "no stream.hls.high";
  }],
  ["show seasons", async () => {
    const d = await http.getJson<Json>(`${MX_API}/detail/collection?${q({ type: "tvshow", id: "ee5f8ba6d087fc47627c1bb41bd9916d" })}`);
    const seasons = (d.tabs ?? []).flatMap((t: Json) => t.containers ?? []).filter((c: Json) => c.type === "season");
    return seasons.length > 0 || "no seasons";
  }],
  ["seo resolver", async () => {
    const d = await http.getJson<Json>(`${MX_SEO}?${q({ url: "/show/watch-campus-diaries-series-online-ee5f8ba6d087fc47627c1bb41bd9916d" })}`);
    return Boolean(d.data?.id) || "no data.id";
  }],
  ["cdn playlist", async () => {
    const status = await http.head(`${CDN_BASE}video/1fa01b3507838d346b6a40c8d6d2b115152c48a8a3b5da02da1c792813725751/4/hls/h264_high.m3u8`);
    return status === 200 || `status ${status}`;
  }],
];

let failed = 0;
for (const [name, run] of checks) {
  let result: string | true;
  const started = Date.now();
  try {
    result = await run();
  } catch (e) {
    result = (e as Error).message;
  }
  if (result !== true) failed++;
  const secs = ((Date.now() - started) / 1000).toFixed(1);
  console.log(`${result === true ? "pass" : "FAIL"}  ${name} (${secs}s)${result === true ? "" : `: ${result}`}`);
}
process.exit(failed ? 1 : 0);
