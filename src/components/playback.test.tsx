import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { pruneHistory } from '../hooks/useHeardEpisodes';
import EpisodeList from './EpisodeList';

// jsdom cannot play audio, so these stand-ins record what is playing and let a test finish it.

const showsAB = ['A', 'B'].map((name) => ({
  source: `Show ${name}`,
  audioUrl: `https://audio.test/${name}.mp3`,
  pubDate: 'Sun, 27 Dec 2026 11:00:00 GMT',
}));

let feed = showsAB;
let feedDown = false;
let feedRequests = 0;

const playing = new Set<HTMLMediaElement>();
let heardTogether = false;
let ttsRequests: { text: string; respond: (ok: boolean) => void }[] = [];
let spoken: { text: string; finish: () => void }[] = [];
let speaking = false;

const episodeAudio = () => document.querySelector('audio')!;
const announcementAudio = () => [...playing].find((el) => el.src.startsWith('blob:') && !el.loop);
const keptAlive = () => [...playing].some((el) => el.loop);
const audible = () => [...playing].filter((el) => !el.loop);
const episodeIsPlaying = () => playing.has(episodeAudio());

function checkOverlap() {
  if (audible().length + (speaking ? 1 : 0) > 1) heardTogether = true;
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

const nowShowing = (name: string) => screen.findByRole('heading', { name });

async function open(name = 'Show A') {
  cleanup();
  render(<EpisodeList />);
  await nowShowing(name);
  await waitFor(() => expect(document.querySelector('.rhap_play-pause-button')).not.toBeNull());
}

async function failEpisode() {
  playing.delete(episodeAudio());
  await act(async () => {
    episodeAudio().dispatchEvent(new Event('error'));
  });
}

async function returnToApp(afterMs: number) {
  const now = Date.now();
  vi.spyOn(Date, 'now').mockReturnValue(now + afterMs);
  await act(async () => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
}

const minutes = (n: number) => n * 60 * 1000;
const urlOf = (name: string) => `https://audio.test/${name}.mp3`;
const show = (name: string, file = name) => ({ ...showsAB[0], source: `Show ${name}`, audioUrl: urlOf(file) });

beforeEach(async () => {
  playing.clear();
  heardTogether = false;
  ttsRequests = [];
  spoken = [];
  speaking = false;
  localStorage.clear();
  feed = showsAB;
  feedDown = false;
  feedRequests = 0;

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
    if (url.includes('/api/episodes')) {
      feedRequests += 1;
      return feedDown ? Promise.reject(new Error('offline')) : Promise.resolve(Response.json(feed));
    }
    return new Promise((resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
      ttsRequests.push({
        text: new URL(url).searchParams.get('text')!,
        respond: (ok) => resolve({ ok, blob: async () => new Blob() }),
      });
    });
  });

  await open();
});

afterEach(() => {
  vi.useRealTimers();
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

test('something keeps playing through the handoff, so Android does not mute a locked phone', async () => {
  expect(keptAlive()).toBe(false);
  clickPlay();
  expect(keptAlive()).toBe(true);
  await respondToTts(0);
  await finishAnnouncement();
  await waitFor(() => expect(episodeIsPlaying()).toBe(true));

  await finish(episodeAudio());
  expect(audible()).toHaveLength(0);
  expect(keptAlive()).toBe(true);
  await respondToTts(1);
  await finishAnnouncement();
  await waitFor(() => expect(episodeIsPlaying()).toBe(true));
  expect(keptAlive()).toBe(true);

  await finish(episodeAudio());
  await respondToTts(2);
  expect(keptAlive()).toBe(true);
  await finishAnnouncement();
  await waitFor(() => expect(keptAlive()).toBe(false));
});

test('pausing also stops the keep-alive sound', async () => {
  await startShowA();
  await act(async () => {
    episodeAudio().pause();
    episodeAudio().dispatchEvent(new Event('pause'));
  });
  expect(keptAlive()).toBe(false);
});

test('the keep-alive sound has a full sample rate, so Chrome does not muffle what plays with it', async () => {
  const createObjectURL = vi.spyOn(URL, 'createObjectURL');
  vi.resetModules();
  const { setKeepAlive } = await import('../keepAlive');
  setKeepAlive(true);

  const wav = new DataView(await (createObjectURL.mock.calls[0][0] as Blob).arrayBuffer());
  expect(wav.getUint32(24, true)).toBeGreaterThanOrEqual(44100);
  setKeepAlive(false);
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

test('a finished episode is skipped the next time the app opens', async () => {
  await startShowA();
  await finish(episodeAudio());
  await respondToTts(1);

  await open('Show B');
  expect(screen.getByText('Heard')).toBeDefined();
});

test('moving on skips heard episodes, but Next still reaches them', async () => {
  localStorage.setItem('heard_episodes', JSON.stringify([urlOf('B')]));
  feed = [show('A'), show('B'), show('C')];
  await open();
  await startShowA();
  await finish(episodeAudio());
  await nowShowing('Show C');

  fireEvent.click(document.querySelectorAll('.rhap_skip-button')[0]);
  await nowShowing('Show B');
});

test('when everything is heard, Play anyway plays the whole list', async () => {
  localStorage.setItem('heard_episodes', JSON.stringify([urlOf('A'), urlOf('B')]));
  await open();
  fireEvent.click(screen.getByText('Play anyway'));
  await respondToTts(0);
  await finishAnnouncement();
  await waitFor(() => expect(episodeIsPlaying()).toBe(true));
  await finish(episodeAudio());
  await nowShowing('Show B');
  await respondToTts(1);
  await finishAnnouncement();
  await waitFor(() => expect(episodeIsPlaying()).toBe(true));
  await finish(episodeAudio());
  await waitFor(() => expect(ttsRequests[2].text).toContain("That's all"));
  expect(screen.getByText("You're all caught up")).toBeDefined();
});

test('a broken episode is skipped without counting as heard', async () => {
  await startShowA();
  await failEpisode();
  await nowShowing('Show B');
  await respondToTts(1);
  await finishAnnouncement();
  await waitFor(() => expect(episodeIsPlaying()).toBe(true));
  expect(screen.getByText('Unavailable')).toBeDefined();
  expect(localStorage.getItem('heard_episodes') ?? '').not.toContain('A.mp3');
});

test('a lost connection keeps the episode and its position, and Retry resumes it', async () => {
  const reload = vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
  await startShowA();
  localStorage.setItem(`progress_${urlOf('A')}`, '40');
  feedDown = true;
  await failEpisode();
  await screen.findByText('The connection was lost.');
  await nowShowing('Show A');

  feedDown = false;
  fireEvent.click(screen.getByText('Retry'));
  expect(reload).toHaveBeenCalled();
  await respondToTts(1);
  await finishAnnouncement();
  await waitFor(() => expect(episodeIsPlaying()).toBe(true));
  expect(episodeAudio().currentTime).toBe(40);
});

test('stops with a message when no other show will load', async () => {
  await startShowA();
  await failEpisode();
  await nowShowing('Show B');
  await failEpisode();
  await screen.findByText('No more shows could be loaded.');
  expect(playing.size).toBe(0);

  fireEvent.click(screen.getByText('Retry'));
  await nowShowing('Show A');
});

test('an episode stuck without progress is treated as broken', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  await open();
  await startShowA();
  await act(async () => {
    vi.advanceTimersByTime(30000);
  });
  vi.useRealTimers();
  await nowShowing('Show B');
});

test('a failed list shows an error, and Retry loads it', async () => {
  feedDown = true;
  cleanup();
  render(<EpisodeList />);
  await screen.findByText("Your news didn't load");
  feedDown = false;
  fireEvent.click(screen.getByText('Retry'));
  await nowShowing('Show A');
});

test('refreshing during playback leaves the episode alone and updates the others', async () => {
  await startShowA();
  feed = [show('A', 'A2'), show('B', 'B2')];
  await returnToApp(minutes(10));
  await waitFor(() => expect(feedRequests).toBe(2));
  expect(episodeIsPlaying()).toBe(true);
  expect(episodeAudio().src).toBe(urlOf('A'));

  await finish(episodeAudio());
  await waitFor(() => expect(episodeAudio().src).toBe(urlOf('B2')));
});

test('returning soon does not reload, and an unused app picks up new episodes', async () => {
  await returnToApp(minutes(1));
  expect(feedRequests).toBe(1);

  feed = [show('A', 'A2'), show('B')];
  await returnToApp(minutes(10));
  await waitFor(() => expect(episodeAudio().src).toBe(urlOf('A2')));
});

test('a failed refresh keeps the list', async () => {
  feedDown = true;
  await returnToApp(minutes(10));
  await waitFor(() => expect(feedRequests).toBe(2));
  await nowShowing('Show A');
});

test('the next announcement is downloaded once, before the episode ends', async () => {
  await startShowA();
  vi.spyOn(episodeAudio(), 'duration', 'get').mockReturnValue(100);
  episodeAudio().currentTime = 80;
  await act(async () => {
    episodeAudio().dispatchEvent(new Event('timeupdate'));
  });
  await respondToTts(1);
  expect(ttsRequests[1].text).toContain('From Show B');
  expect(episodeIsPlaying()).toBe(true);

  await finish(episodeAudio());
  await finishAnnouncement();
  await waitFor(() => expect(episodeIsPlaying()).toBe(true));
  expect(ttsRequests).toHaveLength(2);
});

test('leaving an episode near its end counts as heard', async () => {
  await startShowA();
  vi.spyOn(episodeAudio(), 'duration', 'get').mockReturnValue(100);
  episodeAudio().currentTime = 80;
  clickNext();
  await nowShowing('Show B');
  expect(localStorage.getItem('heard_episodes')).toContain('A.mp3');
});

test('tapping a show in the list plays it', async () => {
  fireEvent.click(screen.getAllByText('Show B')[0]);
  await nowShowing('Show B');
  await respondToTts(0);
  await finishAnnouncement();
  await waitFor(() => expect(episodeIsPlaying()).toBe(true));
});

test('history is forgotten 60 days after an episode leaves the feed', () => {
  const day = 24 * 60 * 60 * 1000;
  localStorage.setItem('heard_episodes', JSON.stringify([urlOf('old')]));
  localStorage.setItem(`progress_${urlOf('old')}`, '5');
  const start = Date.now();
  pruneHistory(showsAB, start);
  pruneHistory(showsAB, start + 59 * day);
  expect(localStorage.getItem('heard_episodes')).toContain('old');
  pruneHistory(showsAB, start + 61 * day);
  expect(localStorage.getItem('heard_episodes')).toBe('[]');
  expect(localStorage.getItem(`progress_${urlOf('old')}`)).toBeNull();
});
