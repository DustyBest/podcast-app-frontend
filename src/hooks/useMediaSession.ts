import { useEffect } from 'react';
import type { Episode } from '../types';

interface UseMediaSessionProps {
  episode: Episode;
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

export function useMediaSession({
  episode,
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
