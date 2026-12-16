/** Project-wide constants. */

export const ADDON_ID = "community.muft";
/** Placeholder product name; change here only. */
export const ADDON_NAME = "Muft";
/** Proves ownership of the stremio-addons.net listing (public by design: it sits in the manifest). */
export const STREMIO_ADDONS_CONFIG = {
  issuer: "https://stremio-addons.net",
  signature:
    "eyJhbGciOiJkaXIiLCJlbmMiOiJBMTI4Q0JDLUhTMjU2In0..QtIxmPnS0VlpEdobjJfrMw.yFQf8VGZuhNRMbJoD9NMKbpBi18UeTQIc2l2I8Ys-s4gzCMO9KSMGBPo0zc4opJ2ForZ5VZCLPZrqiUDpL4gEQ2tqf5AyytmPB1KUfN4BS76hDrYn7fRxgsFBr8Q-zbx.UVx1Gw5-tpMEbdBGrszI9g",
};

export const MX_API = "https://api.mxplayer.in/v1/web";
export const MX_SEO = "https://seo.mxplayer.in/v1/api/seo/get-url-details";
/** CDN host for MX streams. Stream paths are stored relative to this. */
export const CDN_BASE = "https://d3sgzbosmwirao.cloudfront.net/";
/** Site address for stream URLs when MUFT_PUBLIC_URL is unset: the local preview server. */
export const LOCAL_PUBLIC_URL = "http://127.0.0.1:8765";

export const JUSTWATCH_API = "https://apis.justwatch.com/graphql";
export const TMDB_API = "https://api.themoviedb.org/3";
export const IMDB_SUGGEST = "https://v3.sg.media-imdb.com/suggestion/x";

/** Minimum gap between requests to the same host. */
export const PAUSE_MS = 250;
/**
 * MX's API sits behind a CloudFront rate-based firewall: ~4 requests/second got the build blocked
 * after about a minute of show scraping. Keep these hosts near 200 requests per 5 minutes.
 */
export const HOST_PAUSE_MS: Record<string, number> = {
  "api.mxplayer.in": 1500,
  "seo.mxplayer.in": 1000,
};
/** Waits between attempts are 1, 2, 4, 8 s: rides out ~15 s network blips without hammering. */
export const MAX_ATTEMPTS = 5;
/** Per request attempt (headers + body). Large JustWatch/TMDB pages finish in a few seconds. */
export const REQUEST_TIMEOUT_MS = 60_000;
export const BROWSER_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

/** Query parameters every MX API call sends. */
export function MX_PARAMS(userId: string): Record<string, string> {
  return {
    "device-density": "2",
    platform: "com.mxplay.desktop",
    "content-languages": "hi,en",
    userid: userId,
  };
}

// Matching thresholds.
export const YEAR_TOLERANCE = 1;
export const RUNTIME_TOLERANCE = 0.07;
export const MIN_FACTS = 2;
export const MIN_SHARED_ACTORS = 2;
/** Credit search looks back this far: Hindi dubs carry the dub's year, often years later. */
export const DUB_WINDOW_YEARS = 15;
/** Cap on credit-search candidates per title (each costs a TMDB call). */
export const MAX_CREDIT_CANDIDATES = 60;

/** MX "movies" shorter than this are promos/clips (reality-show teasers), never on TMDB. */
export const CLIP_MAX_SEC = 15 * 60;
/** MX vs TMDB episode length ratio above which a series is treated as re-cut (Talaq: 43 vs 19 min). */
export const MAX_EPISODE_LENGTH_RATIO = 1.6;

// Build guards.
export const MAX_CATALOG_SHRINK = 0.2;
export const HEALTH_SAMPLE = 50;
export const MAX_HEALTH_FAILURE = 0.1;
