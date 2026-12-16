/**
 * MX's API (api.mxplayer.in) blocks GitHub's runners outright; its CDN and SEO resolver don't.
 * With MUFT_MX_PROXY set (http://[user:pass@]host:port, ideally an Indian residential proxy), only
 * requests to the API go through it. Everything else (TMDB, JustWatch, the CDN) stays direct, so
 * proxy traffic is just the scrape's JSON.
 *
 * Proxied requests use undici's own fetch with its ProxyAgent: Node's built-in fetch can't take an
 * agent from a different undici version than the one bundled with Node.
 */
import { ProxyAgent, fetch as undiciFetch } from "undici";

export const MX_PROXY_HOSTS = ["api.mxplayer.in"];

/** For createHttp's fetchFor; undefined when no proxy is configured. */
export function mxProxyFetch(proxyUrl: string | undefined, hosts = MX_PROXY_HOSTS): ((url: string) => typeof fetch | undefined) | undefined {
  if (!proxyUrl) return undefined;
  try {
    new URL(proxyUrl);
  } catch {
    throw new Error("MUFT_MX_PROXY is not a valid URL (expected http://[user:pass@]host:port)");
  }
  const agent = new ProxyAgent(proxyUrl);
  const proxied = ((input: string, init?: RequestInit) =>
    undiciFetch(input, { ...(init as object), dispatcher: agent })) as unknown as typeof fetch;
  return (url) => (hosts.includes(new URL(url).host) ? proxied : undefined);
}

/** For logs: the proxy's address without credentials. */
export function proxyLabel(proxyUrl: string | undefined): string {
  if (!proxyUrl) return "direct";
  const u = new URL(proxyUrl);
  return `${u.protocol}//${u.host}`;
}
