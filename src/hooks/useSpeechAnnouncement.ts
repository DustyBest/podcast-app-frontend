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

// 1. ElevenLabs Audio Fetcher via Backend Proxy
async function playElevenLabsAnnouncement(text: string, signal: AbortSignal): Promise<boolean> {
  try {
    const rawBase = import.meta.env.VITE_API_BASE_URL || '';
    
    // Ensure base URL starts with https:// to prevent domain concatenation
    let apiBase = rawBase.trim();
    if (!apiBase.startsWith('http://') && !apiBase.startsWith('https://')) {
      apiBase = `https://${apiBase}`;
    }
    
    // Fall back to Railway domain if variable is empty or invalid
    if (!rawBase || rawBase.trim() === '' || apiBase === 'https://') {
      apiBase = 'https://podcast-app-backend-production.up.railway.app';
    }

    // Remove any trailing slash
    apiBase = apiBase.replace(/\/$/, '');

    const res = await fetch(`${apiBase}/api/tts?text=${encodeURIComponent(text)}`, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(TTS_FETCH_TIMEOUT_MS)]),
    });

    if (!res.ok) return false;

    const blob = await res.blob();
    if (signal.aborted) return false;

    const audioUrl = URL.createObjectURL(blob);
    const audio = new Audio(audioUrl);

    return await new Promise((resolve) => {
      const finish = (played: boolean) => {
        audio.onended = null;
        audio.onerror = null;
        audio.pause();
        URL.revokeObjectURL(audioUrl);
        resolve(played);
      };

      audio.onended = () => finish(true);
      audio.onerror = () => finish(false);
      signal.addEventListener('abort', () => finish(false), { once: true });
      audio.play().catch(() => finish(false));
    });
  } catch {
    return false;
  }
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

  return { announce, cancelAnnouncement };
}
