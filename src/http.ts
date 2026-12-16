/**
 * Paced HTTP client: at least PAUSE_MS between requests to the same host,
 * retries on network errors, timeouts, 429 and 5xx with exponential backoff.
 */
import { BROWSER_UA, MAX_ATTEMPTS, PAUSE_MS, REQUEST_TIMEOUT_MS } from "./config.js";

export interface Http {
  getJson<T = unknown>(url: string, init?: RequestInit): Promise<T>;
  getText(url: string, init?: RequestInit): Promise<string>;
  /** Returns the final HTTP status (0 on network failure); never throws. */
  head(url: string): Promise<number>;
}

export interface HttpOptions {
  pauseMs?: number;
  /** Slower pacing for specific hosts (e.g. rate-limited APIs). */
  hostPauseMs?: Record<string, number>;
  maxAttempts?: number;
  backoffMs?: number;
  /** How long to back off when a CloudFront firewall blocks us. */
  blockedWaitMs?: number;
  maxBlockedRetries?: number;
  /** Per attempt, covering headers and body: a stalled connection otherwise hangs the build forever. */
  timeoutMs?: number;
  /** A different fetch for some URLs (e.g. MX's API through a proxy); undefined = the global fetch. */
  fetchFor?: (url: string) => typeof fetch | undefined;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** An abort signal that fires after ms; setTimeout-based so tests can drive it with fake timers. */
function deadline(ms: number) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(new Error(`timed out after ${ms} ms`)), ms);
  return { signal: ctrl.signal, timedOut: () => ctrl.signal.aborted, clear: () => clearTimeout(timer) };
}

/** URLs in error messages end up in reports and CI logs: never let credentials through. */
const SECRET_PARAMS = /([?&](?:api_key|apikey|key|token|access_token)=)[^&#\s]+/gi;
export const redact = (url: string) => url.replace(SECRET_PARAMS, "$1***");
const retryable = (status: number) => status === 429 || status >= 500;

/** CloudFront's rate-limit block: 403 + "Error from cloudfront" + "Request blocked" page. */
async function isFirewallBlock(res: Response): Promise<boolean> {
  if (res.status !== 403 || !/error from cloudfront/i.test(res.headers.get("x-cache") ?? "")) return false;
  return /request blocked/i.test(await res.clone().text());
}

export function createHttp(opts: HttpOptions = {}): Http {
  const pauseMs = opts.pauseMs ?? PAUSE_MS;
  const hostPauseMs = opts.hostPauseMs ?? {};
  const maxAttempts = opts.maxAttempts ?? MAX_ATTEMPTS;
  const backoffMs = opts.backoffMs ?? 1000;
  const blockedWaitMs = opts.blockedWaitMs ?? 300_000;
  const maxBlockedRetries = opts.maxBlockedRetries ?? 3;
  const timeoutMs = opts.timeoutMs ?? REQUEST_TIMEOUT_MS;
  // Looked up per call (not captured once) so tests can stub the global fetch.
  const fetchOf = (url: string): typeof fetch => opts.fetchFor?.(url) ?? globalThis.fetch;
  const nextSlot = new Map<string, number>();

  /** Reserve the next free slot for this host and wait for it. */
  async function waitTurn(url: string) {
    const host = new URL(url).host;
    const now = Date.now();
    const slot = Math.max(now, nextSlot.get(host) ?? 0);
    nextSlot.set(host, slot + (hostPauseMs[host] ?? pauseMs));
    if (slot > now) await sleep(slot - now);
  }

  /** Returns the response body; the body is read inside the loop so a stalled body is retried too. */
  async function request(url: string, init: RequestInit = {}): Promise<string> {
    let lastError = "";
    let blocks = 0;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      await waitTurn(url);
      const limit = deadline(timeoutMs);
      try {
        const res = await fetchOf(url)(url, {
          ...init,
          signal: limit.signal,
          headers: { "User-Agent": BROWSER_UA, ...(init.headers ?? {}) },
        });
        if (res.ok) return await res.text();
        if (await isFirewallBlock(res)) {
          if (blocks++ >= maxBlockedRetries) throw new Error(`Blocked by the server's firewall ${blocks} times`);
          limit.clear();
          await sleep(blockedWaitMs); // back off; this attempt doesn't count
          attempt--;
          continue;
        }
        lastError = `HTTP ${res.status}`;
        if (!retryable(res.status)) break;
      } catch (e) {
        if (/firewall/.test((e as Error).message)) throw new Error(`${(e as Error).message} for ${redact(url)}`);
        if (limit.timedOut()) {
          lastError = `timed out after ${timeoutMs} ms`;
        } else {
          // fetch() hides the real reason (ECONNRESET, ETIMEDOUT, ENOTFOUND…) in error.cause.
          const cause = (e as { cause?: { code?: string; message?: string } }).cause;
          const detail = cause?.code ?? cause?.message;
          lastError = `${(e as Error).message}${detail ? ` (${detail})` : ""}`;
        }
      } finally {
        limit.clear();
      }
      if (attempt < maxAttempts) await sleep(backoffMs * 2 ** (attempt - 1));
    }
    throw new Error(`${lastError} for ${redact(url)}`);
  }

  return {
    getText(url, init) {
      return request(url, init);
    },
    async getJson<T>(url: string, init?: RequestInit) {
      const body = await request(url, init);
      try {
        return JSON.parse(body) as T;
      } catch {
        throw new Error(`Expected JSON from ${redact(url)}, got: ${body.slice(0, 80)}`);
      }
    },
    async head(url) {
      let status = 0;
      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        await waitTurn(url);
        const limit = deadline(timeoutMs);
        try {
          status = (await fetchOf(url)(url, { method: "HEAD", signal: limit.signal, headers: { "User-Agent": BROWSER_UA } })).status;
          if (!retryable(status)) return status;
        } catch {
          status = 0;
        } finally {
          limit.clear();
        }
        if (attempt < maxAttempts) await sleep(backoffMs * 2 ** (attempt - 1));
      }
      return status;
    },
  };
}

