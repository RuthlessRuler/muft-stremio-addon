# Muft

A Stremio addon (also works in Nuvio) that plays the free part of MX Player's catalog: Indian films and series, Hindi dubs of South Indian, Korean, Turkish and Chinese shows, and MX originals.

Muft is **fully static**. A weekly build scrapes MX Player's free catalog, matches every title to its IMDb/TMDB entry, and commits the result to this repo; GitHub Pages serves it as plain JSON and playlist files. There is no server, and no video ever passes through Muft: your player streams straight from MX Player's CDN.

> **Disclaimer.** Muft is an independent, unofficial project. It is not affiliated with, endorsed by or sponsored by MX Player, Amazon or Amazon MX Player. All titles, names and trademarks belong to their respective owners. Muft hosts no video.

## Install

Open the [install page](https://ruthlessruler.github.io/muft-stremio-addon/) and use **Install in Stremio**, or add the manifest URL in Stremio or Nuvio:

```
https://ruthlessruler.github.io/muft-stremio-addon/manifest.json
```

The install page also has a searchable list of every title on MX Player's free catalog, showing which are ready to play.

## What you get

- **Streams for films and episodes**, looked up by IMDb id (Stremio) or TMDB id (Nuvio).
- **Two catalogs to browse**, *MX Player films* and *MX Player series* (newest first, 100 per page), on Stremio's Board and Discover. They list every published title: by IMDb id (Stremio's Cinemeta shows the page, with poster), or as `tmdb:<id>` for titles IMDb doesn't have. Those pages need a TMDB meta addon such as TMDB Addon or AIOMetadata; without one, only those titles show no details. Listing sites also test the addon's streams with catalog titles.
- **Fixed quality you choose:** each video is offered as separate **1080p**, **720p** and **480p** streams. The player stays at the quality you pick instead of switching with your connection. A video only offers the qualities MX has for it (about 1,200 videos are 480p only).
- **Language versions:**
  - A video with several audio tracks (e.g. Hindi, Tamil, Telugu in one stream) shows as one stream per quality; switch language from the player's audio menu.
  - When MX ships a separate title per language (e.g. *Captain Miller* and *Captain Miller (Hindi)*), each version is its own set of streams, labelled with its language.
  - Autoplay keeps the same language version **and** quality for the next episode (`bingeGroup`).
- **English subtitles** where MX has them (most titles).
- DRM-protected titles (MX's paid tier) are left out: they can't play outside MX's apps.
- **Titles MX takes offline stay** as long as their video still plays from MX's CDN. Each weekly build checks them again and drops any that stop playing (for series, episode by episode).

## How it works

```
GitHub Actions, weekly
  scrape MX  →  match titles  →  map episodes  →  checks  →  commit data/ to main
  (reuses data/catalog.json)

GitHub Actions, on every push to main (and after the weekly build)
  npm run render  →  public/  →  GitHub Pages  →  smoke test
  (offline: reads only data/)

GitHub Pages, static files
  manifest.json, catalog/…                              addon manifest and browsable catalogs
  stream/movie/tt….json, stream/series/tt…:S:E.json     which streams exist for a title
  q/<video>/1080.m3u8, 720.m3u8, 480.m3u8               one quality + all audio/subtitle tracks
  index.html, catalog.json, status.json                 install page

Player
  stream list  →  q/ playlist (GitHub Pages)  →  video segments (MX Player's CDN)
```

1. **Scrape** (`src/mx/`): every free film and series, every season and episode, and each video's own HLS master playlist. Unchanged shows and playlists are reused from `data/catalog.json`, so a weekly build only reads what's new. Titles from the last build that MX no longer lists are kept, marked `offlineSince`, while their playlists still answer on the CDN; the shrink guard counts only what MX lists, so a scrape cut short still fails.
2. **Match** (`src/match/`, `src/sources/`): a title is mapped only with evidence. That means a JustWatch link to the same MX page, or a TMDB candidate whose director, lead cast, year and runtime agree; renamed dubs are found through the director's and leads' filmographies. Ambiguous or unproven titles go to a review report instead of being guessed. A wrong mapping is worse than a missing one.
3. **Episodes** (`src/match/episodes.ts`): MX's season/episode numbers are mapped onto TMDB's, by sequence, by absolute order when seasons are split differently, or season by season when only some line up.
4. **Render** (`src/render.ts`, `src/publish/`): one stream file per film/episode, under both its IMDb and TMDB id; one single-quality playlist per video and quality; the install page data. About 80,000 small files. Stream files are named exactly as Stremio and Nuvio request them (`tt…:1:2.json`, `tmdb:123.json`), so the static host needs no rewrites; a title Muft doesn't have gets a 404, which the apps treat as "no streams". The deploy workflow runs this step from the committed `data/`.
5. **Guards** (`src/build.ts`): the build refuses to save anything if the catalog shrinks sharply or if a sample of stream URLs fails a health check. Nothing is committed or deployed, so the site keeps serving the last good data. After each deploy, a smoke test checks the live addon.

### Why the single-quality playlists

MX's master playlist lists every quality (144p–1080p), and players switch between them as bandwidth changes. Pointing a player at MX's 1080p playlist directly would play **without sound**, because MX keeps audio and subtitles in separate tracks. So for each video and quality, Muft writes a small master playlist with just that one quality plus all of MX's audio and subtitle tracks, all linking back to MX's CDN.

## Data in git

Everything a deploy needs is committed under `data/`, so `npm run render` can rebuild the whole site **offline**: no MX, TMDB or JustWatch calls.

| File | What it holds |
|---|---|
| `data/catalog.json` | The MX scrape: titles, episodes, languages, credits, and each video's quality/audio/subtitle tracks. One title per line, so weekly diffs show what changed. |
| `data/mapping.json` | MX title → TMDB/IMDb id, with the evidence used. |
| `data/episodes.json` | Per series: TMDB `season:episode` → MX episode. |
| `data/attempts.json` | Titles that failed to match; retried every 4th build (or when MX changes the title) instead of every build. |
| `data/verified.json` | Hand- and agent-reviewed verdicts with sources (ground truth, see below). |
| `overrides.json` | Manual fixes that win over everything else. |

`public/` and `reports/` are generated and git-ignored.

## Commands

Requires Node 24.

```sh
npm ci
npm test                  # unit tests (vitest)
npm run build             # full build: scrape → match → render → health check (needs TMDB_API_KEY)
npm run render            # re-create public/ from data/ only, no network
npm run smoke -- <url>    # check a live deployment
npm run probe             # check MX's API and CDN are reachable from this machine
```

Preview locally:

```sh
npm run render
python3 -m http.server 8765 --bind 127.0.0.1 --directory public
# open http://127.0.0.1:8765/
```

Stream URLs default to `http://127.0.0.1:8765`, so the playlists work locally, and `tt…:S:E` URLs resolve to their files there too.

### Environment

| Variable | Used by | Purpose |
|---|---|---|
| `TMDB_API_KEY` | build | TMDB v3 API key (`.env` locally, secret in CI). |
| `MUFT_SITE_URL` | build | The live site's address (GitHub repository variable). The build refuses to publish if the catalog shrinks sharply against it. Optional. |
| `MUFT_PUBLIC_URL` | render | Where the site is served; stream URLs and the manifest logo point here. The deploy workflow sets it to the GitHub Pages address. Unset, they point at the local preview server. |
| `MUFT_MX_PROXY` | build, probe | `http://[user:pass@]host:port` of an Indian proxy. Only requests to `api.mxplayer.in` use it; see below. GitHub secret. |
| `MUFT_OFFLINE=1` | build | Reuse `data/catalog.json` without calling MX (e.g. to re-run matching after editing `verified.json`). |
| `MUFT_LIMIT` | build | Scrape only the first N titles (testing). |

## Weekly build and deploy

- **`build.yml`** runs every **Monday 06:00 IST** (and on demand): `npm test` → `npm run build` → commit `data/` to `main` → upload `reports/` as an artifact → deploy. It needs the `TMDB_API_KEY` and `MUFT_MX_PROXY` secrets, and optionally the `MUFT_SITE_URL` variable.
- **`deploy.yml`** runs on every push to `main`, on demand, and after the weekly build: `npm test` → `npm run render` → publish `public/` to GitHub Pages → `npm run smoke` against the live site. In the repository settings, Pages must be set to deploy from **GitHub Actions**.
- **`probe.yml`** (manual) checks that MX is reachable from GitHub's runners.

## MX blocks GitHub's runners

MX Player's API (`api.mxplayer.in`) rejects requests from GitHub Actions outright (a CloudFront firewall block, not a rate limit). Its CDN and SEO resolver don't, and Indian residential connections work. So the build can send **only the API requests** through a proxy in India: set the `MUFT_MX_PROXY` secret to `http://user:pass@host:port`. TMDB, JustWatch and the video CDN stay direct, so the proxy only carries the scrape's JSON (tens of MB a week, more on a first full scrape).

Where the proxy can come from:

- **A residential proxy provider with Indian IPs** (pay per GB; the weekly volume is small). Most likely to keep working, since MX lets home connections through.
- **Your own machine in India**, running a small HTTP proxy (e.g. tinyproxy) and reachable from the runner, for example over Tailscale (`tailscale/github-action`). Free, but the machine must be online when the build runs.
- **A VM in an Indian cloud region.** Cheapest to run, but it's unknown whether MX blocks cloud (datacenter) addresses or only non-Indian ones; check with the probe first.

Run the **Probe MX access** workflow after setting the secret: it uses the same proxy and reports each check in seconds (`pass`, or `FAIL … Blocked by the server's firewall`).

## Fixing matches

The build writes `reports/review.json` with every title it couldn't map confidently, and why. To settle one, add an entry to `data/verified.json`:

```jsonc
{
  "mxId": "…", "mxTitle": "Dilwala: The Real Man", "kind": "movie",
  "tmdbId": 12274, "tmdbTitle": "Kuselan",
  "verdict": "same",            // same | different | unsure | not-on-tmdb
  "evidence": "Pasupathy and Vadivelu are credited on both; the Telugu version has a different cast.",
  "url": "https://…", "checkedAt": "2026-12-05"
}
```

Optional fields:
- `publish: false`: right title, but don't publish (e.g. MX re-cut the series into different-length episodes).
- `correctTmdbId`: with `different`, the real original.
- `episodeOffset: {"season": 1}`: added to MX's numbering (MX S1 = TMDB S2).
- `episodes: "as-is"`: trust MX's numbering when TMDB's entry lists only some episodes.
- `episodes: "absolute"`: walk MX's episodes in order across TMDB's seasons.

Then re-run matching without touching MX: `MUFT_OFFLINE=1 npm run build`.
