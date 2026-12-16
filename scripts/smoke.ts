/**
 * Checks a live deployment: npm run smoke -- https://<site-url>
 * Exit code 1 on any failure.
 */
const origin = (process.argv[2] ?? "").replace(/\/$/, "");
if (!/^https?:\/\//.test(origin)) {
  console.error("Usage: npm run smoke -- https://<deployment-url>");
  process.exit(2);
}
async function get(path: string) {
  const res = await fetch(origin + path);
  const text = await res.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, json, cors: res.headers.get("access-control-allow-origin") };
}

const streams = (r: { json: any }) => (Array.isArray(r.json?.streams) ? r.json.streams.length : -1);

const checks: Array<[string, () => Promise<true | string>]> = [
  ["install page", async () => { const r = await get("/"); return r.status === 200 || `status ${r.status}`; }],
  ["manifest", async () => {
    const r = await get("/manifest.json");
    return (r.status === 200 && r.json?.resources?.includes("stream")) || `status ${r.status}`;
  }],
  ["CORS header", async () => { const r = await get("/manifest.json"); return r.cors === "*" || `got ${r.cors}`; }],
  ["series by IMDb id (Campus Diaries S2E1)", async () => {
    const r = await get("/stream/series/tt15295490:2:1.json");
    return streams(r) > 0 || `status ${r.status}, streams ${streams(r)}`;
  }],
  ["series with encoded colons", async () => {
    const r = await get("/stream/series/tt15295490%3A2%3A1.json");
    return streams(r) > 0 || `status ${r.status}, streams ${streams(r)}`;
  }],
  ["movie by TMDB id", async () => {
    const index = (await get("/streams-index.json")).json ?? {};
    const path = Object.keys(index).find((p) => p.startsWith("stream/movie/tmdb:"));
    if (!path) return "no TMDB movie in streams-index.json";
    const r = await get(`/${path}`);
    return streams(r) > 0 || `${path} → status ${r.status}`;
  }],
  ["unknown title answers 404 with CORS", async () => {
    const r = await get("/stream/movie/tt0000000.json");
    return (r.status === 404 && r.cors === "*") || `status ${r.status}, cors ${r.cors}`;
  }],
  ["missing episode answers 404", async () => {
    const r = await get("/stream/series/tt15295490:9:9.json");
    return r.status === 404 || `status ${r.status}`;
  }],
  ["catalog page", async () => {
    const r = await get("/catalog/movie/muft-movies.json");
    return (r.status === 200 && Array.isArray(r.json?.metas) && r.json.metas.length > 0) || `status ${r.status}`;
  }],
  ["Configure button reaches the install page", async () => {
    const res = await fetch(origin + "/configure");
    return res.status === 200 || `status ${res.status}`;
  }],
  ["fixed-quality playlist holds exactly one quality", async () => {
    const r = await get("/stream/series/tt15295490:2:1.json");
    const s = r.json?.streams?.find((x: { url?: string }) => /\/q\/.+\.m3u8$/.test(x.url ?? ""));
    if (!s) return "no stream points at a q/ playlist";
    const res = await fetch(s.url);
    const text = await res.text();
    const variants = (text.match(/#EXT-X-STREAM-INF/g) ?? []).length;
    const type = res.headers.get("content-type") ?? "";
    return (res.status === 200 && variants === 1 && /^https:\/\//m.test(text) && type.includes("mpegurl")) ||
      `status ${res.status}, ${variants} qualities, ${type}`;
  }],
  ["site data", async () => {
    const r = await get("/status.json");
    return (r.status === 200 && typeof r.json?.ready === "number" && !("sample" in r.json)) || `status ${r.status}`;
  }],
];

let failed = 0;
for (const [name, run] of checks) {
  let result: true | string;
  try { result = await run(); } catch (e) { result = (e as Error).message; }
  if (result !== true) failed++;
  console.log(`${result === true ? "pass" : "FAIL"}  ${name}${result === true ? "" : `: ${result}`}`);
}
process.exit(failed ? 1 : 0);
