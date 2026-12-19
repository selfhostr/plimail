// Speech-to-text over the OpenAI-compatible `POST {base}/audio/transcriptions` (OpenAI, Mistral's Voxtral and the
// self-hosted Whisper servers answer it), through ai/http.ts like every provider call (so the outbound guard and
// the byte caps apply). The audio and the text are never logged here.
import { randomUUID } from 'node:crypto';
import { AiFailure, failureOfHttp, failureOfStatus, unusableAnswer } from './errors.ts';
import type { AiHttp } from './http.ts';
import { readAll } from './providers.ts';

export type TranscriptionTarget = {
  /** Without a trailing slash. */
  baseUrl: string;
  apiKey: string | null;
  model: string;
  /** The operator's own address (environment): no outbound guard. */
  trusted: boolean;
};

export type AudioFile = { data: Uint8Array; contentType: string; filename: string };

export type Transcription = { text: string; language: string | null };

const quote = (s: string) => s.replace(/[\r\n"\\]/g, '_');

/** The multipart form: `model`, `response_format` and `file`; no `language`, so the provider detects it. */
export function multipartBody(boundary: string, model: string, file: AudioFile): Uint8Array {
  const head = (name: string, extra = '') =>
    `--${boundary}\r\nContent-Disposition: form-data; name="${name}"${extra}\r\n`;
  const parts: (string | Uint8Array)[] = [
    `${head('model')}\r\n${model}\r\n`,
    `${head('response_format')}\r\n${'json'}\r\n`,
    `${head('file', `; filename="${quote(file.filename)}"`)}Content-Type: ${quote(file.contentType)}\r\n\r\n`,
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
    res.cancel();
    throw failureOfStatus(res.status, res.headers);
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

/** Words of a text, for the 40-word rule of the summary; any script that writes with spaces. */
export function countWords(text: string): number {
  const t = text.trim();
  return t ? t.split(/\s+/u).length : 0;
}
