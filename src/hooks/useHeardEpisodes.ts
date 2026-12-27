import { useCallback, useState } from 'react';
import type { Episode } from '../types';
import { STORAGE_PREFIX } from './useProgressPersistence';

const HEARD_KEY = 'heard_episodes';
const LAST_SEEN_KEY = 'episodes_last_seen';
const KEEP_MS = 60 * 24 * 60 * 60 * 1000;

function readJson<T>(key: string, fallback: T): T {
  try {
    return (JSON.parse(localStorage.getItem(key) ?? 'null') as T) ?? fallback;
  } catch {
    return fallback;
  }
}

export function readHeard(): Set<string> {
  const saved = readJson<unknown>(HEARD_KEY, []);
  return new Set(Array.isArray(saved) ? (saved as string[]) : []);
}

// Forgets heard marks and saved positions of episodes that left the feed 60 days ago
export function pruneHistory(feed: Episode[], now = Date.now()) {
  const lastSeen = readJson<Record<string, number>>(LAST_SEEN_KEY, {});
  const heard = readHeard();
  const withProgress = Object.keys(localStorage)
    .filter((key) => key.startsWith(STORAGE_PREFIX))
    .map((key) => key.slice(STORAGE_PREFIX.length));

  for (const { audioUrl } of feed) lastSeen[audioUrl] = now;
  for (const url of [...heard, ...withProgress]) lastSeen[url] ??= now;

  for (const [url, seen] of Object.entries(lastSeen)) {
    if (now - seen < KEEP_MS) continue;
    delete lastSeen[url];
    heard.delete(url);
    localStorage.removeItem(`${STORAGE_PREFIX}${url}`);
  }

  localStorage.setItem(LAST_SEEN_KEY, JSON.stringify(lastSeen));
  localStorage.setItem(HEARD_KEY, JSON.stringify([...heard]));
}

export function useHeardEpisodes() {
  const [heard, setHeard] = useState<ReadonlySet<string>>(readHeard);

  const markHeard = useCallback((audioUrl: string) => {
    const next = readHeard().add(audioUrl);
    localStorage.setItem(HEARD_KEY, JSON.stringify([...next]));
    setHeard(next);
  }, []);

  return { heard, markHeard };
}
