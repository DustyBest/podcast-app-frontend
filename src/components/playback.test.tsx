import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import EpisodeList from './EpisodeList';

// jsdom cannot play audio, so these stand-ins record what is playing and let a test finish it.

const episodes = ['A', 'B'].map((name) => ({
  source: `Show ${name}`,
  audioUrl: `https://audio.test/${name}.mp3`,
  pubDate: 'Sun, 27 Dec 2026 11:00:00 GMT',
}));

const playing = new Set<HTMLMediaElement>();
let heardTogether = false;
let ttsRequests: { text: string; respond: (ok: boolean) => void }[] = [];
let spoken: { text: string; finish: () => void }[] = [];
let speaking = false;

const episodeAudio = () => document.querySelector('audio')!;
const announcementAudio = () => [...playing].find((el) => el.src.startsWith('blob:'));
const episodeIsPlaying = () => playing.has(episodeAudio());

function checkOverlap() {
  if (playing.size + (speaking ? 1 : 0) > 1) heardTogether = true;
}

async function finish(el: HTMLMediaElement) {
  playing.delete(el);
  await act(async () => {
    el.dispatchEvent(new Event('ended'));
  });
}

async function respondToTts(index: number, ok = true) {
  await waitFor(() => expect(ttsRequests.length).toBeGreaterThan(index));
  await act(async () => ttsRequests[index].respond(ok));
}

async function finishAnnouncement() {
  await waitFor(() => expect(announcementAudio()).toBeDefined());
  await finish(announcementAudio()!);
}

const clickPlay = () => fireEvent.click(document.querySelector('.rhap_play-pause-button')!);
const clickNext = () => fireEvent.click(document.querySelectorAll('.rhap_skip-button')[1]);

beforeEach(async () => {
  playing.clear();
  heardTogether = false;
  ttsRequests = [];
  spoken = [];
  speaking = false;
  localStorage.clear();

  vi.spyOn(HTMLMediaElement.prototype, 'paused', 'get').mockImplementation(function (this: HTMLMediaElement) {
    return !playing.has(this);
  });
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(async function (this: HTMLMediaElement) {
    playing.add(this);
    // Real browsers also deliver this event after play() returns
    queueMicrotask(() => {
      checkOverlap();
      this.dispatchEvent(new Event('play'));
    });
  });
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(function (this: HTMLMediaElement) {
    playing.delete(this);
  });

  URL.createObjectURL = () => `blob:${Math.random()}`;
  URL.revokeObjectURL = () => {};

  vi.stubGlobal(
    'SpeechSynthesisUtterance',
    class extends EventTarget {
      text: string;
      constructor(text: string) {
        super();
        this.text = text;
      }
    }
  );
  vi.stubGlobal('speechSynthesis', {
    getVoices: () => [],
    cancel: () => {
      speaking = false;
    },
    speak: (utterance: EventTarget & { text: string }) => {
      speaking = true;
      checkOverlap();
      spoken.push({
        text: utterance.text,
        finish: () => {
          speaking = false;
          utterance.dispatchEvent(new Event('end'));
        },
      });
    },
  });

  vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
    if (url.includes('/api/episodes')) return Promise.resolve(Response.json(episodes));
    return new Promise((resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
      ttsRequests.push({
        text: new URL(url).searchParams.get('text')!,
        respond: (ok) => resolve({ ok, blob: async () => new Blob() }),
      });
    });
  });

  render(<EpisodeList />);
  await screen.findByText('Show A');
  await waitFor(() => expect(document.querySelector('.rhap_play-pause-button')).not.toBeNull());
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  expect(heardTogether).toBe(false);
});

async function startShowA() {
  clickPlay();
  await respondToTts(0);
  await finishAnnouncement();
  await waitFor(() => expect(episodeIsPlaying()).toBe(true));
}

test('the episode waits for its announcement', async () => {
  clickPlay();
  await respondToTts(0);
  await waitFor(() => expect(announcementAudio()).toBeDefined());
  expect(ttsRequests[0].text).toContain('From Show A');
  expect(episodeIsPlaying()).toBe(false);

  await finishAnnouncement();
  await waitFor(() => expect(episodeIsPlaying()).toBe(true));
});

test('continues to the next show when an episode ends', async () => {
  await startShowA();
  await finish(episodeAudio());

  await respondToTts(1);
  expect(ttsRequests[1].text).toContain('From Show B');
  await finishAnnouncement();
  await waitFor(() => expect(episodeIsPlaying()).toBe(true));
  expect(episodeAudio().src).toContain('B.mp3');
});

test('Next announces and plays the next show', async () => {
  await startShowA();
  clickNext();

  await respondToTts(1);
  await finishAnnouncement();
  await waitFor(() => expect(episodeIsPlaying()).toBe(true));
  expect(episodeAudio().src).toContain('B.mp3');
});

test('Next drops an announcement that is still loading, and keeps saved positions apart', async () => {
  localStorage.setItem('progress_https://audio.test/A.mp3', '30');
  clickPlay();
  await waitFor(() => expect(ttsRequests).toHaveLength(1));
  clickNext();
  await respondToTts(0);
  expect(announcementAudio()).toBeUndefined();

  await respondToTts(1);
  await finishAnnouncement();
  await waitFor(() => expect(episodeIsPlaying()).toBe(true));
  expect(episodeAudio().src).toContain('B.mp3');
  expect(episodeAudio().currentTime).toBe(0);
});

test('resumes from the saved position after the announcement', async () => {
  localStorage.setItem('progress_https://audio.test/A.mp3', '30');
  clickPlay();
  await act(async () => {
    episodeAudio().dispatchEvent(new Event('timeupdate'));
  });
  await respondToTts(0);
  expect(ttsRequests[0].text).toContain('Continuing Show A');
  await finishAnnouncement();
  await waitFor(() => expect(episodeIsPlaying()).toBe(true));
  expect(episodeAudio().currentTime).toBe(30);
});

test('tapping play again while the announcement loads skips it', async () => {
  clickPlay();
  await waitFor(() => expect(ttsRequests).toHaveLength(1));
  clickPlay();
  await waitFor(() => expect(episodeIsPlaying()).toBe(true));

  await respondToTts(0);
  expect(announcementAudio()).toBeUndefined();
  expect(spoken).toHaveLength(0);
});

test("the browser's voice takes over when the backend refuses, and the episode still waits", async () => {
  clickPlay();
  await respondToTts(0, false);
  await waitFor(() => expect(spoken).toHaveLength(1));
  expect(episodeIsPlaying()).toBe(false);

  await act(async () => spoken[0].finish());
  await waitFor(() => expect(episodeIsPlaying()).toBe(true));
});
