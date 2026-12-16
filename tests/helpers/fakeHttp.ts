import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Http } from "../../src/http.js";

export const fixture = (rel: string) =>
  readFileSync(fileURLToPath(new URL(`../fixtures/${rel}`, import.meta.url)), "utf8");
export const fixtureJson = <T = any>(rel: string): T => JSON.parse(fixture(rel));

/** An Http whose responses come from a router function; records every URL requested. */
export function fakeHttp(route: (url: URL, init?: RequestInit) => unknown): Http & { calls: string[]; inits: Array<RequestInit | undefined> } {
  const calls: string[] = [];
  const inits: Array<RequestInit | undefined> = [];
  const resolve = (u: string, init?: RequestInit) => {
    calls.push(u);
    inits.push(init);
    const out = route(new URL(u), init);
    if (out instanceof Error) throw out;
    if (out === undefined) throw new Error(`HTTP 404 for ${u}`);
    return out;
  };
  return {
    calls,
    inits,
    async getJson<T>(u: string, init?: RequestInit) { return resolve(u, init) as T; },
    async getText(u: string, init?: RequestInit) { return String(resolve(u, init)); },
    async head(u: string) { calls.push(u); return 200; },
  };
}
