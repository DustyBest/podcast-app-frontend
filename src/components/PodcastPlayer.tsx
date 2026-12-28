import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type MouseEvent, type Ref } from 'react';
import AudioPlayer from 'react-h5-audio-player';
import 'react-h5-audio-player/lib/styles.css';
import { isConnected } from '../episodes';
import { useMediaSession } from '../hooks/useMediaSession';
import { getProgress, useProgressPersistence } from '../hooks/useProgressPersistence';
import { buildEpisodeAnnouncement, useSpeechAnnouncement } from '../hooks/useSpeechAnnouncement';
import { setKeepAlive } from '../keepAlive';
import type { Episode } from '../types';

export type PlayerHandle = {
  isActive: () => boolean; // Playing, announcing, or moving between episodes
  isStarted: () => boolean; // Part of the current episode has been played
  playEpisode: (episode: Episode) => void; // Call during a tap
};

interface PodcastPlayerProps {
  ref?: Ref<PlayerHandle>;
  episode: Episode;
  previous: Episode;
  next: Episode;
  upNext: Episode | null; // What plays after this episode; null ends the session
  retryFrom: Episode;
  onSelect: (episode: Episode) => void;
  onHeard: (audioUrl: string) => void;
  onFailed: (audioUrl: string) => void;
  onFinished: () => void;
}

const GOODBYE = "That's all for today. See you next time!";
const NEARLY_DONE_SECONDS = 30;
const STUCK_CHECK_MS = 5000;
const STUCK_CHECKS = 4;

const PROBLEMS = {
  offline: 'The connection was lost.',
  'none-left': 'No more shows could be loaded.',
};

const announcementFor = ({ source, audioUrl, pubDate }: Episode) =>
  buildEpisodeAnnouncement(source, getProgress(audioUrl) > 2, pubDate);

const PodcastPlayer = ({
  ref,
  episode,
  previous,
  next,
  upNext,
  retryFrom,
  onSelect,
  onHeard,
  onFailed,
  onFinished,
}: PodcastPlayerProps) => {
  const { source, audioUrl, image } = episode;
  const title = episode.title?.trim();

  const [imageLoaded, setImageLoaded] = useState(false);
  const [problem, setProblem] = useState<keyof typeof PROBLEMS | null>(null);
  const audioRef = useRef<InstanceType<typeof AudioPlayer> | null>(null);
  // 'pending': not announced yet. 'announcing': the episode must stay silent. 'done': plays normally.
  const introRef = useRef<'pending' | 'announcing' | 'done'>('pending');
  const autoStartRef = useRef(false);
  const wantsPlayRef = useRef(false);
  const unlockedRef = useRef(false);
  const failingUrlRef = useRef<string | null>(null);
  const needsReloadRef = useRef(false);
  const [announcementMessage, setAnnouncementMessage] = useState('');

  const { announce, cancelAnnouncement, prepareAnnouncement, unlockAnnouncements } = useSpeechAnnouncement();
  const { handleListen, clearProgress, getSavedProgress } = useProgressPersistence(audioUrl, audioRef);

  // The lock screen should offer Pause during announcements too, when the episode itself is silent
  const setWantsPlay = useCallback((wantsPlay: boolean) => {
    wantsPlayRef.current = wantsPlay;
    setKeepAlive(wantsPlay);
    if ('mediaSession' in navigator) navigator.mediaSession.playbackState = wantsPlay ? 'playing' : 'paused';
  }, []);

  const playFromSavedPosition = useCallback(async () => {
    const audioEl = audioRef.current?.audio?.current;
    if (!audioEl) return;

    introRef.current = 'done';

    // duration is NaN until metadata loads; seeking then sets the start position
    const progress = getSavedProgress();
    if (progress > 0 && !(progress >= audioEl.duration)) {
      audioEl.currentTime = progress;
    }

    setAnnouncementMessage(`${source} is now playing.`);
    try {
      await audioEl.play();
    } catch (error) {
      console.warn('Playback failed', error);
    }
  }, [getSavedProgress, source]);

  const startWithAnnouncement = useCallback(async () => {
    introRef.current = 'announcing';
    audioRef.current?.audio?.current?.pause();

    const result = await announce(announcementFor(episode));
    if (result === 'ended') await playFromSavedPosition();
  }, [announce, episode, playFromSavedPosition]);

  // Mobile browsers only allow a later play() if the element was first played during a tap.
  // Pausing straight away means nothing is heard.
  const unlockAudio = useCallback(() => {
    unlockAnnouncements();
    const audioEl = audioRef.current?.audio?.current;
    if (!audioEl || unlockedRef.current) return;

    unlockedRef.current = true;
    if (introRef.current !== 'pending') return;
    audioEl.play().catch(() => {});
    audioEl.pause();
  }, [unlockAnnouncements]);

  // Every way of asking for playback ends up here, so an announcement and an episode never overlap.
  const requestPlay = useCallback(() => {
    const audioEl = audioRef.current?.audio?.current;
    if (!audioEl) return;

    setProblem(null);
    setWantsPlay(true);
    if (audioEl.error || needsReloadRef.current) {
      needsReloadRef.current = false;
      introRef.current = 'pending';
      audioEl.load();
    }

    if (introRef.current === 'pending') {
      unlockAudio();
      void startWithAnnouncement();
      return;
    }

    // Asking to play during an announcement skips the rest of it
    cancelAnnouncement();
    if (introRef.current === 'announcing') {
      void playFromSavedPosition();
    } else {
      audioEl.play().catch((error) => console.warn('Playback failed', error));
    }
  }, [cancelAnnouncement, playFromSavedPosition, setWantsPlay, startWithAnnouncement, unlockAudio]);

  // Position updates also arrive while the episode is held back, and would overwrite the saved position
  const handleProgress = useCallback(() => {
    if (introRef.current !== 'done') return;
    handleListen();

    const audioEl = audioRef.current?.audio?.current;
    if (audioEl && audioEl.duration - audioEl.currentTime < NEARLY_DONE_SECONDS) {
      prepareAnnouncement(upNext ? announcementFor(upNext) : GOODBYE);
    }
  }, [handleListen, prepareAnnouncement, upNext]);

  const stop = useCallback(() => {
    setWantsPlay(false);
    cancelAnnouncement();
    if (introRef.current === 'announcing') introRef.current = 'pending';
    audioRef.current?.audio?.current?.pause();
  }, [cancelAnnouncement, setWantsPlay]);

  // Also covers pauses made by the player's own button, or by the phone for a call
  const handlePause = useCallback(() => {
    const audioEl = audioRef.current?.audio?.current;
    if (introRef.current === 'done' && audioEl?.paused && !audioEl.ended) setWantsPlay(false);
  }, [setWantsPlay]);

  useEffect(() => {
    introRef.current = 'pending';
    failingUrlRef.current = null;
    needsReloadRef.current = false;
    setAnnouncementMessage('');
    setProblem(null);

    if (autoStartRef.current) {
      autoStartRef.current = false;
      void startWithAnnouncement();
    } else {
      setWantsPlay(false);
    }

    return cancelAnnouncement;
  }, [audioUrl, cancelAnnouncement, setWantsPlay, startWithAnnouncement]);

  useEffect(() => () => setKeepAlive(false), []);

  const startEpisode = useCallback(
    (target: Episode) => {
      if (target.audioUrl === audioUrl) {
        onSelect(target); // Clears its Unavailable mark
        requestPlay();
        return;
      }
      cancelAnnouncement();
      setWantsPlay(true);
      autoStartRef.current = true;
      onSelect(target);
    },
    [audioUrl, cancelAnnouncement, onSelect, requestPlay, setWantsPlay]
  );

  const playEpisode = useCallback(
    (target: Episode) => {
      if (target.audioUrl === audioUrl) {
        if (!wantsPlayRef.current) startEpisode(target);
        return;
      }

      unlockAudio();

      const audioEl = audioRef.current?.audio?.current;
      if (audioEl && introRef.current === 'done') {
        const left = audioEl.duration - audioEl.currentTime;
        if (left < NEARLY_DONE_SECONDS && audioEl.currentTime > left) {
          clearProgress();
          onHeard(audioUrl);
        }
      }
      startEpisode(target);
    },
    [audioUrl, clearProgress, onHeard, startEpisode, unlockAudio]
  );

  useImperativeHandle(
    ref,
    () => ({
      isActive: () => wantsPlayRef.current,
      isStarted: () => introRef.current === 'done' || getSavedProgress() > 0,
      playEpisode,
    }),
    [getSavedProgress, playEpisode]
  );

  const handleEnded = useCallback(async () => {
    introRef.current = 'pending';
    clearProgress();
    onHeard(audioUrl);

    if (upNext) {
      startEpisode(upNext);
      return;
    }

    onFinished();
    setAnnouncementMessage(GOODBYE);
    await announce(GOODBYE);
    // Something else may have been started during the goodbye
    if (introRef.current === 'pending' && !autoStartRef.current) setWantsPlay(false);
  }, [announce, audioUrl, clearProgress, onFinished, onHeard, setWantsPlay, startEpisode, upNext]);

  const upNextRef = useRef(upNext);
  useEffect(() => {
    upNextRef.current = upNext;
  }, [upNext]);

  const handleFailure = useCallback(async () => {
    if (failingUrlRef.current === audioUrl) return;
    failingUrlRef.current = audioUrl;
    needsReloadRef.current = true;

    const connected = await isConnected();
    if (failingUrlRef.current !== audioUrl) return; // Moved to another episode meanwhile
    failingUrlRef.current = null;

    if (!connected) {
      stop();
      introRef.current = 'pending';
      setProblem('offline');
      return;
    }

    console.warn('Episode could not be played', audioUrl);
    onFailed(audioUrl);

    const target = upNextRef.current;
    if (!target) {
      stop();
      introRef.current = 'pending';
      setProblem('none-left');
    } else if (wantsPlayRef.current) {
      startEpisode(target);
    } else {
      onSelect(target);
    }
  }, [audioUrl, onFailed, onSelect, startEpisode, stop]);

  // A dropped connection often reports no error; the position just stops moving
  useEffect(() => {
    let lastTime = -1;
    let checks = 0;
    const timer = setInterval(() => {
      const audioEl = audioRef.current?.audio?.current;
      const shouldMove = audioEl && wantsPlayRef.current && introRef.current === 'done' && !audioEl.paused;
      if (!shouldMove || audioEl.currentTime !== lastTime) {
        lastTime = audioEl?.currentTime ?? -1;
        checks = 0;
        return;
      }
      checks += 1;
      if (checks === STUCK_CHECKS) {
        checks = 0;
        void handleFailure();
      }
    }, STUCK_CHECK_MS);
    return () => clearInterval(timer);
  }, [handleFailure]);

  // Catches playback that did not go through requestPlay, such as the player's keyboard shortcuts
  const handlePlay = useCallback(() => {
    if (audioRef.current?.audio?.current?.paused) return;
    if (introRef.current === 'done') setWantsPlay(true);
    else requestPlay();
  }, [requestPlay, setWantsPlay]);

  // The player's own button would start the episode before onPlay could stop it
  const handleClickCapture = useCallback(
    (event: MouseEvent<HTMLDivElement>) => {
      if (introRef.current === 'done' && !needsReloadRef.current) return;
      if (!(event.target as Element).closest('.rhap_play-pause-button')) return;
      event.stopPropagation();
      requestPlay();
    },
    [requestPlay]
  );

  const handleNext = useCallback(() => playEpisode(next), [next, playEpisode]);
  const handlePrevious = useCallback(() => playEpisode(previous), [playEpisode, previous]);

  const seekBy = useCallback((seconds: number) => {
    const audioEl = audioRef.current?.audio?.current;
    if (!audioEl) return;
    audioEl.currentTime = Math.min(Math.max(audioEl.currentTime + seconds, 0), audioEl.duration || Infinity);
  }, []);

  useMediaSession({
    episode,
    audioRef,
    onPlay: requestPlay,
    onPause: stop,
    onNext: handleNext,
    onPrevious: handlePrevious,
    onSeekBy: seekBy,
  });

  const playerClassName = useMemo(
    () =>
      'rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-400 focus-visible:ring-offset-2 focus-visible:ring-offset-gray-900',
    []
  );

  return (
    <div className="max-w-md mx-auto p-4 relative bg-gray-900 rounded-lg shadow-lg text-white">
      <div className="w-full aspect-square mb-4 relative">
        {!imageLoaded && (
          <div className="absolute inset-0 bg-gray-700 animate-pulse rounded-md z-0" aria-hidden="true" />
        )}

        {image && (
          <img
            src={image}
            alt={source ? `${source} cover art` : 'Podcast cover art'}
            onLoad={() => setImageLoaded(true)}
            className={`w-full h-full object-cover rounded-md transition-opacity duration-500 z-10 ${
              imageLoaded ? 'opacity-100' : 'opacity-0'
            }`}
            loading="lazy"
          />
        )}
      </div>

      <h2
        id="podcast-player-title"
        className="text-xl font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-400 focus-visible:ring-offset-2 focus-visible:ring-offset-gray-900"
      >
        {source}
      </h2>
      {title && <p className="mt-1 text-gray-300 line-clamp-2">{title}</p>}

      {problem && (
        <div role="alert" className="mt-4 p-3 flex items-center justify-between gap-3 bg-gray-800 rounded-md">
          <span>{PROBLEMS[problem]}</span>
          <button
            type="button"
            onClick={() => (problem === 'none-left' ? startEpisode(retryFrom) : requestPlay())}
            className="shrink-0 min-h-11 px-5 bg-orange-500 hover:bg-orange-400 text-gray-900 font-semibold rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
          >
            Retry
          </button>
        </div>
      )}

      <div className="mt-4">
        <div onClickCapture={handleClickCapture}>
          {/* Quick-Jump Shortcut Bar */}
          <div className="flex justify-center items-center gap-6 mb-3">
            <button
              type="button"
              onClick={() => seekBy(-10)}
              className="flex items-center gap-1 text-xs font-semibold px-3 py-1.5 bg-gray-800 hover:bg-gray-700 active:bg-gray-600 rounded-full border border-gray-700 text-gray-200 transition-colors focus-visible:ring-2 focus-visible:ring-orange-400"
              aria-label="Rewind 10 seconds"
            >
              <svg className="w-4 h-4 fill-current" viewBox="0 0 24 24">
                <path d="M12.5 3C17.15 3 21 6.85 21 11.5C21 16.15 17.15 20 12.5 20C8.64 20 5.41 17.41 4.41 13.88L6.45 13.29C7.2 15.93 9.62 18 12.5 18C16.09 18 19 15.09 19 11.5C19 7.91 16.09 5 12.5 5C10.15 5 8.09 6.25 6.95 8.12L9 10.17H3V4.17L5.38 6.55C6.96 4.38 9.56 3 12.5 3Z" />
              </svg>
              -10s
            </button>

            <button
              type="button"
              onClick={() => seekBy(30)}
              className="flex items-center gap-1 text-xs font-semibold px-3 py-1.5 bg-gray-800 hover:bg-gray-700 active:bg-gray-600 rounded-full border border-gray-700 text-gray-200 transition-colors focus-visible:ring-2 focus-visible:ring-orange-400"
              aria-label="Skip 30 seconds"
            >
              +30s
              <svg className="w-4 h-4 fill-current" viewBox="0 0 24 24">
                <path d="M11.5 3C6.85 3 3 6.85 3 11.5C3 16.15 6.85 20 11.5 20C15.36 20 18.59 17.41 19.59 13.88L17.55 13.29C16.8 15.93 14.38 18 11.5 18C7.91 18 5 15.09 5 11.5C5 7.91 7.91 5 11.5 5C13.85 5 15.91 6.25 17.05 8.12L15 10.17H21V4.17L18.62 6.55C17.04 4.38 14.44 3 11.5 3Z" />
              </svg>
            </button>
          </div>

          <AudioPlayer
            ref={audioRef}
            src={audioUrl}
            autoPlayAfterSrcChange={false}
            showSkipControls={true}
            showJumpControls={false}
            customAdditionalControls={[]}
            aria-label={source ? `Audio player for ${source}` : 'Audio player'}
            onListen={handleProgress}
            onClickNext={handleNext}
            onClickPrevious={handlePrevious}
            onEnded={handleEnded}
            onPlay={handlePlay}
            onPause={handlePause}
            onError={() => void handleFailure()}
            className={playerClassName}
          />
        </div>
      </div>

      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {announcementMessage}
      </div>
    </div>
  );
};

export default PodcastPlayer;