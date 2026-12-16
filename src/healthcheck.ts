/** HEAD-checks a random sample of published stream URLs plus every URL that changed. */
import { HEALTH_SAMPLE } from "./config.js";

export async function checkStreams(
  all: string[],
  mustCheck: string[],
  head: (url: string) => Promise<number>,
  random: () => number = Math.random,
): Promise<{ checked: number; failed: string[] }> {
  const pool = [...new Set(all)];
  // Partial Fisher–Yates shuffle for the sample.
  for (let i = 0; i < Math.min(HEALTH_SAMPLE, pool.length); i++) {
    const j = i + Math.floor(random() * (pool.length - i));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  const targets = [...new Set([...pool.slice(0, HEALTH_SAMPLE), ...mustCheck])];
  const failed: string[] = [];
  for (const url of targets) if ((await head(url)) !== 200) failed.push(url);
  return { checked: targets.length, failed };
}
