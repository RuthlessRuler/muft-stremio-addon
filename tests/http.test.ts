import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHttp } from "../src/http.js";
import { MAX_ATTEMPTS, PAUSE_MS } from "../src/config.js";

function textResponse(body: string, status = 200) {
  return new Response(body, { status });
}

describe("paced http client", () => {
  let calls: Array<{ url: string; at: number }>;

  beforeEach(() => {
    vi.useFakeTimers();
    calls = [];
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  function stubFetch(respond: (url: string, n: number) => Response) {
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL) => {
      const url = String(input);
      calls.push({ url, at: Date.now() });
      return respond(url, calls.length);
    }));
  }

  it("waits PAUSE_MS between two calls to the same host", async () => {
    stubFetch(() => textResponse("ok"));
    const http = createHttp();
    const both = Promise.all([http.getText("https://a.example/1"), http.getText("https://a.example/2")]);
    await vi.advanceTimersByTimeAsync(PAUSE_MS + 50);
    await both;
    expect(calls).toHaveLength(2);
    expect(calls[1].at - calls[0].at).toBeGreaterThanOrEqual(PAUSE_MS);
  });

  it("does not delay calls to different hosts", async () => {
    stubFetch(() => textResponse("ok"));
    const http = createHttp();
    const both = Promise.all([http.getText("https://a.example/1"), http.getText("https://b.example/1")]);
    await vi.advanceTimersByTimeAsync(10);
    await both;
    expect(calls[1].at - calls[0].at).toBeLessThan(PAUSE_MS);
  });

  it("retries 429 and 5xx up to MAX_ATTEMPTS then throws", async () => {
    stubFetch((_, n) => textResponse("busy", n === 1 ? 429 : 503));
    const http = createHttp();
    const result = http.getText("https://a.example/x").catch((e: Error) => e);
    await vi.advanceTimersByTimeAsync(60_000);
    const err = await result;
    expect(calls).toHaveLength(MAX_ATTEMPTS);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toContain("503");
  });

  it("returns the body when a retry succeeds", async () => {
    stubFetch((_, n) => (n === 1 ? textResponse("busy", 500) : textResponse("fine")));
    const http = createHttp();
    const result = http.getText("https://a.example/x");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await result).toBe("fine");
  });

  it("rides out a network outage of several seconds", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL) => {
      calls.push({ url: String(input), at: Date.now() });
      if (calls.length < 5) throw new TypeError("fetch failed");
      return textResponse("back");
    }));
    const http = createHttp();
    const result = http.getText("https://a.example/x");
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await result).toBe("back");
    expect(calls).toHaveLength(5);
    expect(calls[4].at - calls[0].at).toBeGreaterThanOrEqual(15_000);
  });

  it("names the underlying network error when it gives up", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => {
      throw Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" }) });
    }));
    const http = createHttp();
    const result = http.getText("https://a.example/x").catch((e: Error) => e);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(((await result) as Error).message).toContain("ECONNRESET");
  });

  it("never puts API keys in error messages", async () => {
    stubFetch(() => textResponse("nope", 404));
    const http = createHttp();
    const result = http.getJson("https://api.themoviedb.org/3/movie/1?append_to_response=credits&api_key=SECRET123").catch((e: Error) => e);
    await vi.advanceTimersByTimeAsync(10);
    const message = ((await result) as Error).message;
    expect(message).not.toContain("SECRET123");
    expect(message).toContain("api_key=***");
  });

  it("does not retry a 404", async () => {
    stubFetch(() => textResponse("nope", 404));
    const http = createHttp();
    const result = http.getText("https://a.example/x").catch((e: Error) => e);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(calls).toHaveLength(1);
    expect(((await result) as Error).message).toContain("404");
  });

  it("uses a slower pause for hosts that need it", async () => {
    stubFetch(() => textResponse("ok"));
    const http = createHttp({ hostPauseMs: { "a.example": 1500 } });
    const both = Promise.all([http.getText("https://a.example/1"), http.getText("https://a.example/2")]);
    await vi.advanceTimersByTimeAsync(1600);
    await both;
    expect(calls[1].at - calls[0].at).toBeGreaterThanOrEqual(1500);
  });

  const blocked = () => new Response("<TITLE>ERROR</TITLE> Request blocked.", { status: 403, headers: { "x-cache": "Error from cloudfront" } });

  it("waits out a CloudFront block, then retries", async () => {
    stubFetch((_, n) => (n === 1 ? blocked() : textResponse("back")));
    const http = createHttp({ blockedWaitMs: 300_000 });
    const result = http.getText("https://a.example/x");
    await vi.advanceTimersByTimeAsync(299_000);
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await result).toBe("back");
  });

  it("gives up after repeated blocks with a clear message", async () => {
    stubFetch(() => blocked());
    const http = createHttp({ blockedWaitMs: 1000, maxBlockedRetries: 3 });
    const result = http.getText("https://a.example/x").catch((e: Error) => e);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls).toHaveLength(4);
    expect(((await result) as Error).message).toMatch(/blocked/i);
  });

  it("does not treat an ordinary 403 as a block", async () => {
    stubFetch(() => textResponse("forbidden", 403));
    const http = createHttp({ blockedWaitMs: 1000 });
    const result = http.getText("https://a.example/x").catch((e: Error) => e);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(calls).toHaveLength(1);
    expect(((await result) as Error).message).toContain("403");
  });

  it("getJson throws when the body is not JSON", async () => {
    stubFetch(() => textResponse("<html>blocked</html>"));
    const http = createHttp();
    const result = http.getJson("https://a.example/api").catch((e: Error) => e);
    await vi.advanceTimersByTimeAsync(10);
    const err = (await result) as Error;
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toContain("https://a.example/api");
  });

  it("head returns the status without throwing", async () => {
    stubFetch(() => textResponse("", 403));
    const http = createHttp();
    const result = http.head("https://cdn.example/v.m3u8");
    await vi.advanceTimersByTimeAsync(10);
    expect(await result).toBe(403);
  });

  describe("request timeout", () => {
    /** A connection that never answers, like the stalled CloudFront socket that hung a build for 12 h. */
    const hang = (_: unknown, init?: RequestInit) => new Promise<Response>((_r, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "TimeoutError")));
    });

    it("gives up on a request that never answers and retries it", async () => {
      let n = 0;
      vi.stubGlobal("fetch", vi.fn((u: unknown, init?: RequestInit) => (++n === 1 ? hang(u, init) : Promise.resolve(textResponse("ok")))));
      const http = createHttp({ timeoutMs: 1000 });
      const p = http.getText("https://a.example/x");
      await vi.advanceTimersByTimeAsync(5000);
      await expect(p).resolves.toBe("ok");
      expect(n).toBe(2);
    });

    it("throws a timeout error instead of hanging forever", async () => {
      vi.stubGlobal("fetch", vi.fn(hang));
      const http = createHttp({ timeoutMs: 1000 });
      const p = http.getText("https://a.example/x");
      const settled = expect(p).rejects.toThrow(/timed out after 1000 ms for https:\/\/a\.example\/x/);
      await vi.advanceTimersByTimeAsync(120_000);
      await settled;
    });

    it("also times out a body that stops arriving after the headers", async () => {
      let n = 0;
      vi.stubGlobal("fetch", vi.fn((_u: unknown, init?: RequestInit) => {
        if (++n > 1) return Promise.resolve(textResponse("ok"));
        const body = new ReadableStream({
          start(c) {
            c.enqueue(new TextEncoder().encode("partial"));
            init?.signal?.addEventListener("abort", () => c.error(new DOMException("aborted", "TimeoutError")));
          },
        });
        return Promise.resolve(new Response(body, { status: 200 }));
      }));
      const http = createHttp({ timeoutMs: 1000 });
      const p = http.getText("https://a.example/x");
      await vi.advanceTimersByTimeAsync(5000);
      await expect(p).resolves.toBe("ok");
    });

    it("head returns 0 instead of hanging", async () => {
      vi.stubGlobal("fetch", vi.fn(hang));
      const http = createHttp({ timeoutMs: 1000 });
      const p = http.head("https://a.example/x");
      await vi.advanceTimersByTimeAsync(120_000);
      await expect(p).resolves.toBe(0);
    });
  });

  describe("per-host fetch (MX API through a proxy)", () => {
    it("sends matching URLs through the given fetch and everything else through the global one", async () => {
      stubFetch(() => textResponse("direct"));
      const proxied = vi.fn(async () => textResponse("proxied"));
      const http = createHttp({ fetchFor: (url) => (new URL(url).host === "api.example" ? (proxied as unknown as typeof fetch) : undefined) });
      const both = Promise.all([http.getText("https://api.example/x"), http.getText("https://cdn.example/y")]);
      await vi.advanceTimersByTimeAsync(1000);
      expect(await both).toEqual(["proxied", "direct"]);
      expect(proxied).toHaveBeenCalledTimes(1);
      expect(calls.map((c) => c.url)).toEqual(["https://cdn.example/y"]);
    });

    it("uses it for HEAD requests too", async () => {
      stubFetch(() => textResponse("", 500));
      const proxied = vi.fn(async () => new Response(null, { status: 204 }));
      const http = createHttp({ fetchFor: () => proxied as unknown as typeof fetch });
      const p = http.head("https://api.example/x");
      await vi.advanceTimersByTimeAsync(1000);
      expect(await p).toBe(204);
    });
  });
});

