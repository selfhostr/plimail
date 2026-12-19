// Voice notes of the chat (specs/api/chat-voice.md): what the recorder and the player compute on the client.
import { CHAT_VOICE_MAX_MS, CHAT_VOICE_SUMMARY_MIN_WORDS, CHAT_VOICE_WAVEFORM_MAX } from '@plimail/contract';

export const VOICE_MAX_MS = CHAT_VOICE_MAX_MS;
export const VOICE_BARS = CHAT_VOICE_WAVEFORM_MAX;
export const SPEEDS = [1, 1.5, 2] as const;
export type Speed = (typeof SPEEDS)[number];

/** MediaRecorder types in the order of preference: Opus in WebM (Chrome, Firefox), then AAC in MP4 (Safari). */
const MIME_CANDIDATES = [
  'audio/webm;codecs=opus',
  'audio/webm',
  'audio/mp4;codecs=mp4a.40.2',
  'audio/mp4',
  'audio/ogg;codecs=opus',
];

/** The first type this browser can record, or null when it cannot record at all. */
export function pickRecorderMime(
  recorder: { isTypeSupported(type: string): boolean } | undefined = typeof MediaRecorder === 'undefined'
    ? undefined
    : MediaRecorder,
): string | null {
  if (!recorder) return null;
  return MIME_CANDIDATES.find((t) => recorder.isTypeSupported(t)) ?? null;
}

/** The file extension of a recorded type, for the name the server stores. */
export const extensionOf = (mime: string): string =>
  mime.startsWith('audio/mp4') ? 'm4a' : mime.startsWith('audio/ogg') ? 'ogg' : 'webm';

/** `m:ss`, rounded to the nearest second (at least one second for a note that has some length). */
export function clock(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

/** The loudness of `bars` equal slices of a signal, scaled so the loudest is 100 (a silent signal stays low). */
export function peaksOf(samples: Float32Array, bars: number = VOICE_BARS): number[] {
  if (samples.length === 0) return Array(bars).fill(4);
  const size = Math.max(1, Math.floor(samples.length / bars));
  const raw: number[] = [];
  for (let b = 0; b < bars; b++) {
    let sum = 0;
    let count = 0;
    for (let i = b * size; i < Math.min(samples.length, (b + 1) * size); i++) {
      sum += (samples[i] as number) ** 2;
      count++;
    }
    raw.push(count ? Math.sqrt(sum / count) : 0);
  }
  const top = Math.max(...raw);
  if (top < 0.002) return raw.map(() => 4);
  return raw.map((v) => Math.max(4, Math.round((v / top) * 100)));
}

/** The waveform of a recorded blob; a flat low one when the browser cannot decode what it recorded. */
export async function waveformOf(blob: Blob): Promise<number[]> {
  try {
    const Ctx =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) throw new Error('no audio context');
    const ctx = new Ctx();
    try {
      const audio = await ctx.decodeAudioData(await blob.arrayBuffer());
      return peaksOf(audio.getChannelData(0));
    } finally {
      void ctx.close();
    }
  } catch {
    return Array(VOICE_BARS).fill(20);
  }
}

/** Whether a transcription is long enough for a summary. */
export const canSummarize = (words: number): boolean => words >= CHAT_VOICE_SUMMARY_MIN_WORDS;

/** The next playback speed: 1x, 1.5x, 2x, then back. */
export const nextSpeed = (s: Speed): Speed => SPEEDS[(SPEEDS.indexOf(s) + 1) % SPEEDS.length] as Speed;

export type MicProblem = 'denied' | 'missing' | 'busy' | 'unsupported' | 'other';

/** Why the microphone could not be opened, from the error of getUserMedia. */
export function micProblem(err: unknown): MicProblem {
  const name =
    err instanceof DOMException || (err && typeof err === 'object' && 'name' in err)
      ? String((err as { name: unknown }).name)
      : '';
  if (name === 'NotAllowedError' || name === 'SecurityError' || name === 'PermissionDeniedError')
    return 'denied';
  if (name === 'NotFoundError' || name === 'OverconstrainedError' || name === 'DevicesNotFoundError')
    return 'missing';
  if (name === 'NotReadableError' || name === 'AbortError') return 'busy';
  return 'other';
}

/** The browser can record: a secure page, a microphone API and MediaRecorder with a type we can send. */
export function canRecord(): boolean {
  return (
    typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia && pickRecorderMime() !== null
  );
}
