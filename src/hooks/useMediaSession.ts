import { useEffect, type RefObject } from 'react';
import type AudioPlayer from 'react-h5-audio-player';
import type { Episode } from '../types';

interface UseMediaSessionProps {
  episode: Episode;
  audioRef: RefObject<InstanceType<typeof AudioPlayer> | null>;
  onPlay: () => void;
  onPause: () => void;
  onNext: () => void;
  onPrevious: () => void;
  onSeekBy: (seconds: number) => void;
}

// iPhones may show skip buttons in place of previous/next, and changing shows matters more there
const isIos = () =>
  /iPhone|iPad|iPod/.test(navigator.userAgent) ||
  (navigator.userAgent.includes('Macintosh') && navigator.maxTouchPoints > 1);

const POSITION_EVENTS = ['playing', 'pause', 'seeked', 'durationchange', 'ratechange', 'emptied'];

export function useMediaSession({
  episode,
  audioRef,
  onPlay,
  onPause,
  onNext,
  onPrevious,
  onSeekBy,
}: UseMediaSessionProps) {
  const { source, title, image } = episode;

  useEffect(() => {
    if (!('mediaSession' in navigator)) return;

    navigator.mediaSession.metadata = new MediaMetadata({
      title: title?.trim() || source,
      artist: source,
      artwork: [{ src: image ?? '/pwa-512x512.png', sizes: '512x512' }],
    });
  }, [source, title, image]);

  // The keep-alive loop is a second player, and Chrome only works out the progress bar by itself for one
  useEffect(() => {
    const audioEl = audioRef.current?.audio?.current;
    if (!audioEl || !('mediaSession' in navigator)) return;

    const updatePosition = () => {
      const { duration, currentTime, playbackRate } = audioEl;
      navigator.mediaSession.setPositionState?.(
        Number.isFinite(duration) && duration > 0
          ? { duration, position: Math.min(currentTime, duration), playbackRate }
          : undefined
      );
    };

    for (const event of POSITION_EVENTS) audioEl.addEventListener(event, updatePosition);
    return () => {
      for (const event of POSITION_EVENTS) audioEl.removeEventListener(event, updatePosition);
    };
  }, [audioRef]);

  useEffect(() => {
    if (!('mediaSession' in navigator)) return;

    const handlers: [MediaSessionAction, MediaSessionActionHandler][] = [
      ['play', onPlay],
      ['pause', onPause],
      ['previoustrack', onPrevious],
      ['nexttrack', onNext],
    ];
    if (!isIos()) {
      handlers.push(
        ['seekbackward', (details) => onSeekBy(-(details.seekOffset ?? 10))],
        ['seekforward', (details) => onSeekBy(details.seekOffset ?? 30)]
      );
    }

    const setHandler = (action: MediaSessionAction, handler: MediaSessionActionHandler | null) => {
      try {
        navigator.mediaSession.setActionHandler(action, handler);
      } catch {
        // This browser does not support the button
      }
    };

    for (const [action, handler] of handlers) setHandler(action, handler);
    return () => {
      for (const [action] of handlers) setHandler(action, null);
    };
  }, [onPlay, onPause, onNext, onPrevious, onSeekBy]);
}
