/** Facts read from an HLS master playlist, and the fixed-quality playlists built from them. */

/** Fixed qualities offered to users, best first. A video without any of them offers its best rendition. */
export const QUALITIES = [1080, 720, 480] as const;

/** One video rendition from MX's master playlist; `uri` is relative to the master's folder. */
export interface QualityRendition {
  height: number;
  /** The original #EXT-X-STREAM-INF line. */
  inf: string;
  uri: string;
}

/** What it takes to write single-quality playlists for one video. */
export interface PlaylistParts {
  /** #EXT-X-MEDIA lines (audio and subtitle tracks), URIs relative to the master's folder. */
  media: string[];
  /** The offered qualities, best first. */
  qualities: QualityRendition[];
}

export interface PlaylistFacts {
  maxHeight: number | null;
  subtitleLangs: string[];
  /** Missing when the master has no video renditions (or for data scraped before fixed qualities). */
  playlist?: PlaylistParts;
}

export function parseMaster(text: string): PlaylistFacts {
  let maxHeight: number | null = null;
  const subtitleLangs: string[] = [];
  const media: string[] = [];
  const renditions: QualityRendition[] = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith("#EXT-X-STREAM-INF:")) {
      const m = /RESOLUTION=\d+x(\d+)/.exec(line);
      const height = m ? Number(m[1]) : 0;
      if (m) maxHeight = Math.max(maxHeight ?? 0, height);
      const uri = lines[i + 1]?.trim();
      if (height && uri && !uri.startsWith("#")) renditions.push({ height, inf: line, uri });
    } else if (line.startsWith("#EXT-X-MEDIA:")) {
      media.push(line);
      if (line.includes("TYPE=SUBTITLES")) {
        const lang = /LANGUAGE="([^"]+)"/.exec(line)?.[1];
        if (lang && !subtitleLangs.includes(lang)) subtitleLangs.push(lang);
      }
    }
  }
  const facts: PlaylistFacts = { maxHeight, subtitleLangs };
  if (renditions.length) {
    const pick = (h: number) => renditions.filter((r) => r.height === h).sort((a, b) => bandwidth(b) - bandwidth(a))[0];
    let qualities = QUALITIES.map(pick).filter((r): r is QualityRendition => Boolean(r));
    if (!qualities.length) qualities = [pick(Math.max(...renditions.map((r) => r.height)))];
    facts.playlist = { media, qualities };
  }
  return facts;
}

const bandwidth = (r: QualityRendition) => Number(/BANDWIDTH=(\d+)/.exec(r.inf)?.[1] ?? 0);

/**
 * A master playlist with a single video quality, so players can't switch quality, keeping every
 * audio and subtitle track. `base` is the absolute URL of MX's master folder (ends with "/").
 */
export function singleQualityPlaylist(parts: PlaylistParts, height: number, base: string): string | null {
  const q = parts.qualities.find((r) => r.height === height);
  if (!q) return null;
  const abs = (u: string) => (/^https?:\/\//.test(u) ? u : base + u);
  const media = parts.media.map((l) => l.replace(/URI="([^"]+)"/, (_, u: string) => `URI="${abs(u)}"`));
  return ["#EXTM3U", "#EXT-X-INDEPENDENT-SEGMENTS", ...media, q.inf, abs(q.uri), ""].join("\n");
}
