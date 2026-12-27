import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { fetchEpisodes, firstUnheard, keepEpisode } from '../episodes';
import { pruneHistory, readHeard, useHeardEpisodes } from '../hooks/useHeardEpisodes';
import type { Episode } from '../types';
import EpisodeQueue from './EpisodeQueue';
import PodcastPlayer, { type PlayerHandle } from './PodcastPlayer';

const REFRESH_AFTER_MS = 5 * 60 * 1000; // The backend keeps its list for as long
const START_OVER_AFTER_MS = 6 * 60 * 60 * 1000;

const buttonClass =
  'min-h-11 px-5 py-2 bg-orange-500 hover:bg-orange-400 active:bg-orange-600 text-gray-900 font-semibold rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white';

function EpisodeList() {
  const [feed, setFeed] = useState<{ episodes: Episode[]; current: Episode } | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [failed, setFailed] = useState<ReadonlySet<string>>(new Set());
  const [replaying, setReplaying] = useState(false);
  const { heard, markHeard } = useHeardEpisodes();

  const playerRef = useRef<PlayerHandle>(null);
  const loadedAtRef = useRef(0);
  const requestRef = useRef<AbortController | null>(null);

  const load = useCallback(async () => {
    requestRef.current?.abort();
    const request = new AbortController();
    requestRef.current = request;
    setLoadFailed(false);

    try {
      const fresh = await fetchEpisodes(request.signal);
      if (request.signal.aborted) return;

      const player = playerRef.current;
      const recent = Date.now() - loadedAtRef.current < START_OVER_AFTER_MS;
      const keepCurrent = player ? player.isActive() || (recent && player.isStarted()) : false;

      loadedAtRef.current = Date.now();
      pruneHistory(fresh);
      setFailed(new Set());
      if (!keepCurrent) setReplaying(false);
      setFeed((prev) =>
        prev && keepCurrent
          ? { episodes: keepEpisode(fresh, prev.current), current: prev.current }
          : { episodes: fresh, current: firstUnheard(fresh, readHeard()) }
      );
    } catch (err) {
      if (request.signal.aborted) return;
      console.error('Error fetching episodes:', err);
      setLoadFailed(true); // Only shown when there is no earlier list to keep using
    } finally {
      if (requestRef.current === request) requestRef.current = null;
    }
  }, []);

  useEffect(() => {
    void load();

    const refreshIfOld = () => {
      if (document.visibilityState !== 'visible' || requestRef.current) return;
      if (Date.now() - loadedAtRef.current > REFRESH_AFTER_MS) void load();
    };
    document.addEventListener('visibilitychange', refreshIfOld);
    window.addEventListener('online', refreshIfOld);

    return () => {
      document.removeEventListener('visibilitychange', refreshIfOld);
      window.removeEventListener('online', refreshIfOld);
      requestRef.current?.abort();
      requestRef.current = null;
    };
  }, [load]);

  const select = useCallback((episode: Episode) => {
    setFailed((prev) => new Set([...prev].filter((url) => url !== episode.audioUrl)));
    setFeed((prev) => prev && { ...prev, current: episode });
  }, []);

  const markFailed = useCallback((audioUrl: string) => {
    setFailed((prev) => new Set(prev).add(audioUrl));
  }, []);

  const stopReplaying = useCallback(() => setReplaying(false), []);

  const neighbours = useMemo(() => {
    if (!feed) return null;
    const { episodes, current } = feed;
    const index = episodes.findIndex((e) => e.audioUrl === current.audioUrl);
    return {
      previous: episodes[(index - 1 + episodes.length) % episodes.length],
      next: episodes[(index + 1) % episodes.length],
      upNext:
        episodes
          .slice(index + 1)
          .find((e) => !failed.has(e.audioUrl) && (replaying || !heard.has(e.audioUrl))) ?? null,
    };
  }, [failed, feed, heard, replaying]);

  if (!feed || !neighbours) {
    return (
      <div className="w-full max-w-md px-4">
        <div className="p-4 bg-gray-900 rounded-lg shadow-lg text-white">
          {loadFailed ? (
            <div role="alert" className="py-8 text-center">
              <h2 className="text-xl font-semibold mb-2">Your news didn't load</h2>
              <p className="mb-6 text-gray-300">Check your connection, then try again.</p>
              <button type="button" onClick={() => void load()} className={buttonClass}>
                Retry
              </button>
            </div>
          ) : (
            <>
              <div className="w-full aspect-square mb-4 bg-gray-700 animate-pulse rounded-md" aria-hidden="true" />
              <h2 className="text-xl font-semibold mb-4">Loading Your News...</h2>
              <div className="h-[72px] w-full animate-pulse bg-gray-700 rounded-md" aria-hidden="true" />
            </>
          )}
        </div>
      </div>
    );
  }

  const { episodes, current } = feed;
  const caughtUp = !replaying && episodes.every((e) => heard.has(e.audioUrl));

  return (
    <div className="w-full max-w-md px-4">
      {caughtUp && (
        <div className="mb-4 p-4 flex items-center justify-between gap-4 bg-gray-900 rounded-lg shadow-lg text-white">
          <p className="font-semibold">You're all caught up</p>
          <button
            type="button"
            className={`shrink-0 ${buttonClass}`}
            onClick={() => {
              setReplaying(true);
              playerRef.current?.playEpisode(episodes[0]);
            }}
          >
            Play anyway
          </button>
        </div>
      )}

      <PodcastPlayer
        ref={playerRef}
        episode={current}
        {...neighbours}
        retryFrom={episodes.find((e) => failed.has(e.audioUrl)) ?? current}
        onSelect={select}
        onHeard={markHeard}
        onFailed={markFailed}
        onFinished={stopReplaying}
      />

      <EpisodeQueue
        episodes={episodes}
        currentUrl={current.audioUrl}
        heard={heard}
        failed={failed}
        onSelect={(episode) => playerRef.current?.playEpisode(episode)}
      />
    </div>
  );
}

export default EpisodeList;
