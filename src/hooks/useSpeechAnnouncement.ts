import { useEffect } from 'react';

type AnnouncementResult = 'ended' | 'interrupted';

let cachedVoice: SpeechSynthesisVoice | null = null;
let currentAnnouncement: AbortController | null = null;

const TTS_FETCH_TIMEOUT_MS = 6000;
// Some browsers never report that speech has finished, which would leave the episode waiting forever
const SPEECH_TIMEOUT_MS = 15000;

function loadVoices() {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
  const voices = window.speechSynthesis.getVoices();
  cachedVoice =
    voices.find((v) => v.name.includes('Natural') || v.name.includes('Enhanced')) ??
    voices.find((v) => v.name === 'Google UK English Female') ??
    null;
}

function ensureSpeechSynthesisReady() {
  return typeof window !== 'undefined' && 'speechSynthesis' in window;
}

export function buildEpisodeAnnouncement(name: string, isContinuing: boolean, pubDate?: string) {
  if (pubDate) {
    const dateObj = new Date(pubDate);
    const dayOfWeek = dateObj.toLocaleDateString(undefined, { weekday: 'long' });
    const timeString = dateObj.toLocaleTimeString(undefined, {
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
    });

    return isContinuing
      ? `Continuing ${name}, from ${dayOfWeek} at ${timeString}.`
      : `From ${name}, on ${dayOfWeek} at ${timeString}.`;
  }

  return `From ${name}.`;
}

function getApiBase() {
  const rawBase = (import.meta.env.VITE_API_BASE_URL || '').trim();
  if (!rawBase) return 'https://podcast-app-backend-production.up.railway.app';

  // Ensure base URL starts with https:// to prevent domain concatenation
  const base = /^https?:\/\//.test(rawBase) ? rawBase : `https://${rawBase}`;
  return base.replace(/\/$/, '');
}

// 1. ElevenLabs Audio Fetcher via Backend Proxy
async function fetchClip(text: string, signal?: AbortSignal): Promise<Blob | null> {
  const timeout = AbortSignal.timeout(TTS_FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(`${getApiBase()}/api/tts?text=${encodeURIComponent(text)}`, {
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    return res.ok ? await res.blob() : null;
  } catch {
    return null;
  }
}

// The next announcement, downloaded while the current episode is still playing
let prepared: { text: string; clip: Promise<Blob | null> } | null = null;

function prepareAnnouncement(text: string) {
  if (prepared?.text !== text) prepared = { text, clip: fetchClip(text) };
}

function takeClip(text: string, signal: AbortSignal) {
  const clip = prepared?.text === text ? prepared.clip : fetchClip(text, signal);
  prepared = null;
  return clip;
}

// One player for every announcement: phones may refuse sound from a player that was never started by a tap
let announcer: HTMLAudioElement | null = null;

function getAnnouncer() {
  announcer ??= new Audio();
  return announcer;
}

// Call during a tap
function unlockAnnouncements() {
  if (announcer) return;
  const audio = getAnnouncer();
  audio.play().catch(() => {});
  audio.pause();
}

async function playElevenLabsAnnouncement(text: string, signal: AbortSignal): Promise<boolean> {
  const clip = await takeClip(text, signal);
  if (!clip || signal.aborted) return false;

  const clipUrl = URL.createObjectURL(clip);
  const audio = getAnnouncer();
  audio.src = clipUrl;

  return new Promise((resolve) => {
    const stop = () => finish(false);
    const finish = (played: boolean) => {
      signal.removeEventListener('abort', stop);
      audio.onended = null;
      audio.onerror = null;
      audio.pause();
      URL.revokeObjectURL(clipUrl);
      resolve(played);
    };

    audio.onended = () => finish(true);
    audio.onerror = stop;
    signal.addEventListener('abort', stop, { once: true });
    audio.play().catch(stop);
  });
}

// 2. Native SpeechSynthesis Fallback
function speakWithBrowserVoice(text: string, signal: AbortSignal): Promise<void> {
  if (!ensureSpeechSynthesisReady()) return Promise.resolve();

  const synthesis = window.speechSynthesis;

  return new Promise((resolve) => {
    const utterance = new SpeechSynthesisUtterance(text);
    if (cachedVoice) {
      utterance.voice = cachedVoice;
      utterance.lang = cachedVoice.lang;
    }
    utterance.rate = 0.94;

    const stop = () => {
      synthesis.cancel();
      finish();
    };
    const timer = setTimeout(stop, SPEECH_TIMEOUT_MS);
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
      resolve();
    };

    utterance.addEventListener('end', finish);
    utterance.addEventListener('error', finish);
    signal.addEventListener('abort', stop, { once: true });

    synthesis.cancel();
    synthesis.speak(utterance);
  });
}

// Resolves 'interrupted' if it was cancelled or replaced by a newer announcement
async function announce(text: string): Promise<AnnouncementResult> {
  cancelAnnouncement();
  const controller = new AbortController();
  currentAnnouncement = controller;
  const { signal } = controller;

  const played = await playElevenLabsAnnouncement(text, signal);
  if (!played && !signal.aborted) await speakWithBrowserVoice(text, signal);

  return signal.aborted ? 'interrupted' : 'ended';
}

function cancelAnnouncement() {
  currentAnnouncement?.abort();
  currentAnnouncement = null;
}

export function useSpeechAnnouncement() {
  useEffect(() => {
    if (!ensureSpeechSynthesisReady()) return;
    loadVoices();
    window.speechSynthesis.onvoiceschanged = loadVoices;

    return () => {
      window.speechSynthesis.onvoiceschanged = null;
    };
  }, []);

  return { announce, cancelAnnouncement, prepareAnnouncement, unlockAnnouncements };
}
