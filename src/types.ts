/** Shared data shapes used across the build pipeline. */
import type { PlaylistParts } from "./hls.js";

export type Kind = "movie" | "series";

export interface MxVideo {
  mxId: string;
  /** Relative HLS master path, e.g. "video/<hash>/<v>/hls/h264_high.m3u8". */
  hls: string;
  drm: boolean;
  maxHeight: number | null;
  subtitleLangs: string[];
  /** Audio/subtitle tracks and the offered qualities, for fixed-quality playlists. */
  playlist?: PlaylistParts;
}

/** An episode; season/episode are MX's own sequence numbers. */
export interface MxEpisode extends MxVideo {
  season: number;
  episode: number;
  /** Episode length; null when unknown (e.g. cached from an older scrape). */
  durationSec?: number | null;
}

export interface MxTitle {
  mxId: string;
  kind: Kind;
  title: string;
  year: number | null;
  runtimeSec: number | null;
  languages: string[];
  directors: string[];
  actors: string[];
  publisher: string | null;
  webUrl: string;
  /** Movies only. */
  video?: MxVideo;
  /** Series only. */
  episodes?: MxEpisode[];
  /** Series only: "<seasons>:<episodes>" from MX browse, used to skip unchanged shows. */
  fingerprint?: string;
  /** Series only: when its episodes were last fetched (ISO time). */
  scrapedAt?: string;
  /** Set while MX has taken the title offline but its CDN files still play: the day it went (YYYY-MM-DD). */
  offlineSince?: string;
}

/** A TMDB title considered as a match for an MX title. */
export interface Candidate {
  tmdbId: number;
  kind: Kind;
  title: string;
  altTitles: string[];
  year: number | null;
  runtimeSec: number | null;
  directors: string[];
  /** In billing order. */
  cast: string[];
  imdbId: string | null;
  /** Series only: episodes per regular season. */
  episodeCounts?: number[];
}

export interface TitleMapping {
  mxId: string;
  kind: Kind;
  tmdbId: number;
  imdbId: string | null;
  /** "justwatch-link", "override", or "verified:<facts>". */
  evidence: string;
  /** TMDB release year, used for display. */
  year: number | null;
  /** MX title + year at mapping time; a change triggers re-matching. */
  mxTitle: string;
  mxYear: number | null;
}

export interface ReviewEntry {
  mxId: string;
  title: string;
  reason: string;
  candidates: Array<{
    tmdbId: number;
    title: string;
    year: number | null;
    checks: Record<string, boolean>;
  }>;
}

/** Key is "<tmdbSeason>:<tmdbEpisode>". */
export type EpisodeMap = Map<string, MxEpisode>;
