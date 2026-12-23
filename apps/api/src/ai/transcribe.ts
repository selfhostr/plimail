// Speech-to-text over the OpenAI-compatible `POST {base}/audio/transcriptions` (OpenAI, Mistral's Voxtral and the
// self-hosted Whisper servers answer it), through ai/http.ts like every provider call (so the outbound guard and
// the byte caps apply). The audio and the text are never logged here.
import { randomUUID } from 'node:crypto';
import { AiFailure, failureOfHttp, failureOfStatus, unusableAnswer } from './errors.ts';
import type { AiHttp } from './http.ts';
import { readAll } from './providers.ts';
import { errorText, reasonOfStatus } from './reasons.ts';

export type TranscriptionTarget = {
  /** Without a trailing slash. */
  baseUrl: string;
  apiKey: string | null;
  model: string;
  /** The operator's own address (environment): no outbound guard. */
  trusted: boolean;
};

export type AudioFile = { data: Uint8Array; contentType: string };

/** The name a note is sent under: services read the format from its extension. */
const FILENAMES: Record<string, string> = {
  'audio/webm': 'voice.webm',
  'audio/mp4': 'voice.m4a',
  'audio/ogg': 'voice.ogg',
  'audio/mpeg': 'voice.mp3',
};

export type Transcription = { text: string; language: string | null };

const quote = (s: string) => s.replace(/[\r\n"\\]/g, '_');

/** The multipart form: `model`, `response_format` and `file`; no `language`, so the provider detects it. */
export function multipartBody(boundary: string, model: string, file: AudioFile): Uint8Array {
  const head = (name: string, extra = '') =>
    `--${boundary}\r\nContent-Disposition: form-data; name="${name}"${extra}\r\n`;
  const parts: (string | Uint8Array)[] = [
    `${head('model')}\r\n${model}\r\n`,
    `${head('response_format')}\r\n${'json'}\r\n`,
    `${head('file', `; filename="${FILENAMES[file.contentType] ?? 'voice'}"`)}Content-Type: ${quote(file.contentType)}\r\n\r\n`,
    file.data,
    `\r\n--${boundary}--\r\n`,
  ];
  return Buffer.concat(parts.map((p) => (typeof p === 'string' ? Buffer.from(p, 'utf8') : p)));
}

/** The text (and language when the provider says it) of an audio file. Throws an AiFailure. */
export async function transcribe(
  http: AiHttp,
  t: TranscriptionTarget,
  file: AudioFile,
  signal?: AbortSignal,
): Promise<Transcription> {
  const boundary = `----plimail${randomUUID().replace(/-/g, '')}`;
  const headers: Record<string, string> = {
    'content-type': `multipart/form-data; boundary=${boundary}`,
    accept: 'application/json',
  };
  if (t.apiKey) headers.authorization = `Bearer ${t.apiKey}`;
  let res: Awaited<ReturnType<AiHttp>>;
  try {
    res = await http({
      url: `${t.baseUrl}/audio/transcriptions`,
      headers,
      body: multipartBody(boundary, t.model, file),
      trusted: t.trusted,
      signal,
    });
  } catch (err) {
    throw failureOfHttp(err);
  }
  if (res.status < 200 || res.status >= 300) {
    const failure = failureOfStatus(res.status, res.headers);
    failure.reason = reasonOfStatus(res.status, await errorText(res));
    throw failure;
  }
  let data: unknown;
  try {
    data = JSON.parse(await readAll(res));
  } catch (err) {
    if (err instanceof AiFailure) throw err;
    throw unusableAnswer();
  }
  const o = data && typeof data === 'object' ? (data as Record<string, unknown>) : {};
  if (typeof o.text !== 'string') throw unusableAnswer();
  const language =
    typeof o.language === 'string' && o.language.trim() ? o.language.trim().slice(0, 35) : null;
  return { text: o.text.trim(), language };
}

/** The models a note is sent to once more, by why the chosen one gave no text; null: none is known. */
export type TranscriptionFallback = { format: string | null; model: string | null };

export type NoteTranscription = Transcription & {
  /** The model that gave the text. */
  model: string;
  /** Why the chosen model was left for another; null when it answered itself. */
  left: 'format' | 'model' | null;
};

/**
 * A note's text, whatever the chosen model reads. The recorders give MP4 (iPhone, Safari) and WebM (Chrome), which
 * several cheap models refuse, and nothing here can convert audio: a note the model refuses for its format, or
 * answers with no text at all, is sent once more to `fallback.format`, a model of the same service that reads both.
 * A model the service does not know (retired, or not out for this account) gives way to `fallback.model`. One more
 * request at most; every other failure stands.
 */
export async function transcribeNote(
  http: AiHttp,
  t: TranscriptionTarget,
  fallback: TranscriptionFallback,
  file: AudioFile,
  signal?: AbortSignal,
): Promise<NoteTranscription> {
  let empty: NoteTranscription | null = null;
  let left: 'format' | 'model';
  try {
    const out = { ...(await transcribe(http, t, file, signal)), model: t.model, left: null };
    if (out.text) return out;
    empty = out;
    left = 'format';
  } catch (err) {
    if (!(err instanceof AiFailure) || (err.reason !== 'format' && err.reason !== 'model')) throw err;
    if (!fallback[err.reason] || fallback[err.reason] === t.model) throw err;
    left = err.reason;
  }
  const model = fallback[left];
  if (empty && (!model || model === t.model)) return empty;
  try {
    const out = await transcribe(http, { ...t, model: model as string }, file, signal);
    // Two models hear nothing: a silent note, not a format.
    return empty && !out.text ? empty : { ...out, model: model as string, left };
  } catch (err) {
    if (empty) return empty;
    throw err;
  }
}

/** Words of a text, for the 40-word rule of the summary; any script that writes with spaces. */
export function countWords(text: string): number {
  const t = text.trim();
  return t ? t.split(/\s+/u).length : 0;
}
