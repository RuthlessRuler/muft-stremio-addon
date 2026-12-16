import { describe, expect, it } from "vitest";
import { MX_PROXY_HOSTS, mxProxyFetch, proxyLabel } from "../src/proxy.js";

describe("MX proxy", () => {
  it("is off without a proxy URL", () => {
    expect(mxProxyFetch(undefined)).toBeUndefined();
    expect(mxProxyFetch("")).toBeUndefined();
  });

  it("routes only MX's API host through the proxy", () => {
    const fetchFor = mxProxyFetch("http://user:secret@203.0.113.7:8080")!;
    expect(MX_PROXY_HOSTS).toEqual(["api.mxplayer.in"]);
    expect(fetchFor("https://api.mxplayer.in/v1/web/detail/browseItem?x=1")).toBeTypeOf("function");
    for (const url of ["https://seo.mxplayer.in/v1/api", "https://d3sgzbosmwirao.cloudfront.net/v.m3u8", "https://api.themoviedb.org/3/x"]) {
      expect(fetchFor(url)).toBeUndefined();
    }
  });

  it("never shows credentials when describing the proxy", () => {
    expect(proxyLabel("http://user:secret@203.0.113.7:8080")).toBe("http://203.0.113.7:8080");
    expect(proxyLabel(undefined)).toBe("direct");
  });

  it("rejects a malformed proxy URL with a message that hides it", () => {
    expect(() => mxProxyFetch("not a url user:secret")).toThrow(/MUFT_MX_PROXY is not a valid URL/);
    expect(() => mxProxyFetch("not a url user:secret")).not.toThrow(/secret/);
  });
});
