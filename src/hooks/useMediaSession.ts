import { useEffect } from 'react';

interface UseMediaSessionProps {
  audioUrl?: string;
  source?: string;
  image?: string;
  onPlay: () => void;
  onPause: () => void;
  onNext: () => void;
  onPrevious: () => void;
}

const MEDIA_SESSION_BUTTONS = ['play', 'pause', 'previoustrack', 'nexttrack'] as const;

export function useMediaSession({
  audioUrl,
  source,
  image,
  onPlay,
  onPause,
  onNext,
  onPrevious,
}: UseMediaSessionProps) {
  useEffect(() => {
    if (!audioUrl || !source || !('mediaSession' in navigator)) {
      return;
    }

    const artworkSrc = image ?? '/pwa-512x512.png';

    navigator.mediaSession.metadata = new MediaMetadata({
      title: source,
      artwork: [{ src: artworkSrc, sizes: '512x512', type: 'image/png' }],
    });

    navigator.mediaSession.setActionHandler('play', onPlay);
    navigator.mediaSession.setActionHandler('pause', onPause);
    navigator.mediaSession.setActionHandler('previoustrack', onPrevious);
    navigator.mediaSession.setActionHandler('nexttrack', onNext);

    return () => {
      for (const action of MEDIA_SESSION_BUTTONS) {
        navigator.mediaSession.setActionHandler(action, null);
      }
    };
  }, [audioUrl, source, image, onPlay, onPause, onNext, onPrevious]);
}
