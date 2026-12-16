import { describe, expect, it } from "vitest";
import { parseMaster, singleQualityPlaylist } from "../src/hls.js";
import { fixture } from "./helpers/fakeHttp.js";

describe("parseMaster", () => {
  it("reads the tallest rendition and subtitle languages", () => {
    expect(parseMaster(fixture("hls/master.m3u8"))).toMatchObject({ maxHeight: 1080, subtitleLangs: ["en"] });
  });

  it("handles a playlist without subtitles or resolutions", () => {
    const text = "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000\nlow.m3u8\n";
    expect(parseMaster(text)).toMatchObject({ maxHeight: null, subtitleLangs: [] });
  });

  it("lists each subtitle language once", () => {
    const text = [
      "#EXTM3U",
      '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="s",LANGUAGE="en",URI="a.m3u8"',
      '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="s",LANGUAGE="hi",URI="b.m3u8"',
      '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="t",LANGUAGE="en",URI="c.m3u8"',
      "#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1280x720",
      "v.m3u8",
    ].join("\n");
    expect(parseMaster(text)).toMatchObject({ maxHeight: 720, subtitleLangs: ["en", "hi"] });
  });
});

describe("fixed-quality playlists", () => {
  it("keeps 1080p, 720p and 480p, best first, plus every audio and subtitle track", () => {
    const { playlist } = parseMaster(fixture("hls/master.m3u8"));
    expect(playlist!.qualities.map((q) => [q.height, q.uri])).toEqual([
      [1080, "h264_1080_high_5800k.m3u8"],
      [720, "h264_720_high_3000k.m3u8"],
      [480, "h264_480_high_1750k.m3u8"],
    ]);
    expect(playlist!.media).toHaveLength(2);
    expect(playlist!.media[0]).toContain('TYPE=AUDIO,URI="audio_128000_0_96.m3u8"');
  });

  it("falls back to the best rendition when none of 1080/720/480 exist", () => {
    const text = "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=640x360\na.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=2,RESOLUTION=480x270\nb.m3u8\n";
    expect(parseMaster(text).playlist!.qualities.map((q) => q.height)).toEqual([360]);
  });

  it("has no playlist when there are no renditions", () => {
    expect(parseMaster("#EXTM3U\n").playlist).toBeUndefined();
  });

  it("writes a playlist with one quality and absolute links to MX", () => {
    const { playlist } = parseMaster(fixture("hls/master.m3u8"));
    const base = "https://cdn.example/video/abc/4/hls/";
    const text = singleQualityPlaylist(playlist!, 720, base)!;
    expect(text.match(/#EXT-X-STREAM-INF/g)).toHaveLength(1);
    expect(text).toContain("RESOLUTION=1440x720");
    expect(text).toContain(`\n${base}h264_720_high_3000k.m3u8\n`);
    expect(text).toContain(`URI="${base}audio_128000_0_96.m3u8"`);
    expect(text).toContain(`URI="${base}subtitle_0_eng.m3u8"`);
    expect(text.startsWith("#EXTM3U\n")).toBe(true);
  });

  it("returns null for a quality the video doesn't have", () => {
    const { playlist } = parseMaster(fixture("hls/master.m3u8"));
    expect(singleQualityPlaylist(playlist!, 2160, "https://x/")).toBeNull();
  });
});
