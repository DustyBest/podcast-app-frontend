import type { Episode } from './types';

const EPISODES_URL = 'https://podcast-app-backend-production.up.railway.app/api/episodes';
const LOAD_TIMEOUT_MS = 15000;
const REACHABLE_TIMEOUT_MS = 5000;

export async function fetchEpisodes(signal?: AbortSignal): Promise<Episode[]> {
  const timeout = AbortSignal.timeout(LOAD_TIMEOUT_MS);
  const res = await fetch(EPISODES_URL, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
  if (!res.ok) throw new Error(`Episodes request failed with ${res.status}`);

  const data: unknown = await res.json();
  const episodes = Array.isArray(data)
    ? (data as Partial<Episode>[]).filter((e): e is Episode => Boolean(e?.audioUrl && e.source))
    : [];
  if (!episodes.length) throw new Error('The episode list was empty');
  return episodes;
}

// Tells a broken episode apart from a lost connection, which navigator.onLine often misses on phones
export async function isConnected(): Promise<boolean> {
  if (!navigator.onLine) return false;
  try {
    await fetch(EPISODES_URL, { signal: AbortSignal.timeout(REACHABLE_TIMEOUT_MS), cache: 'no-store' });
    return true;
  } catch {
    return false;
  }
}

export function firstUnheard(episodes: Episode[], heard: ReadonlySet<string>): Episode {
  return episodes.find((e) => !heard.has(e.audioUrl)) ?? episodes[0];
}

// Puts the episode being listened to back into a fresh list, in place of that show's newer one
export function keepEpisode(fresh: Episode[], current: Episode): Episode[] {
  const matches = (e: Episode) => e.audioUrl === current.audioUrl;
  let index = fresh.findIndex(matches);
  if (index < 0) index = fresh.findIndex((e) => e.source === current.source);
  if (index < 0) return [current, ...fresh];
  return fresh.map((e, i) => (i === index ? current : e));
}
