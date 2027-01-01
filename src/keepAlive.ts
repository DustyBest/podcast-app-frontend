// Android 17 mutes a web page playing with the screen off unless Chrome holds a media service, and Chrome
// cannot get that service back while locked. It gives it up within a second of the page playing nothing, or
// only a clip of 5 seconds or less, which is what an announcement is. This inaudible loop runs for as long
// as playback is wanted, so the service lasts from the first tap to the last show.
const LOOP_SECONDS = 10;
// Chrome on Android mixes sounds with the same channel count at the sample rate of whichever started first.
// That is this loop, so a low rate here muffles the announcements and every mono show.
const SAMPLE_RATE = 48000;
const TONE_HZ = 4000;

function createInaudibleWav(): Blob {
  const samples = LOOP_SECONDS * SAMPLE_RATE;
  const view = new DataView(new ArrayBuffer(44 + samples * 2));
  const writeText = (offset: number, text: string) =>
    [...text].forEach((char, i) => view.setUint8(offset + i, char.charCodeAt(0)));

  writeText(0, 'RIFF');
  view.setUint32(4, 36 + samples * 2, true);
  writeText(8, 'WAVEfmt ');
  view.setUint32(16, 16, true); // Size of the format section
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // Mono
  view.setUint32(24, SAMPLE_RATE, true);
  view.setUint32(28, SAMPLE_RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true); // Bits per sample
  writeText(36, 'data');
  view.setUint32(40, samples * 2, true);
  // The quietest possible signal rather than pure silence, which a browser could treat as not playing
  const halfWave = SAMPLE_RATE / TONE_HZ / 2;
  for (let i = 0; i < samples; i++) {
    view.setInt16(44 + i * 2, Math.floor(i / halfWave) % 2 ? 1 : -1, true);
  }

  return new Blob([view.buffer], { type: 'audio/wav' });
}

let loop: HTMLAudioElement | null = null;

// The first call must come during a tap
export function setKeepAlive(active: boolean) {
  if (!active) {
    loop?.pause();
    return;
  }
  if (!loop) {
    loop = new Audio(URL.createObjectURL(createInaudibleWav()));
    loop.loop = true;
  }
  if (loop.paused) loop.play().catch((error) => console.warn('Keep-alive audio failed', error));
}
