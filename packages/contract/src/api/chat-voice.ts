// Team chat voice notes: a recorded file with a waveform and a duration, transcribed in the background by the
// instance's speech-to-text service, summarised on request. Behaviour: specs/api/chat-voice.md.
import { z } from 'zod';
import { CodedErrorBody, ErrorBody } from '../common.ts';
import { defineRoutes } from '../route.ts';

const SPEC = 'specs/api/chat-voice.md';

const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);

/** Longest voice note, in milliseconds (5 minutes). */
export const CHAT_VOICE_MAX_MS = 300_000;
/** Largest voice note file, in bytes (8 MiB); the usual file limit applies too. */
export const CHAT_VOICE_MAX_BYTES = 8 * 1024 * 1024;
/** Most points of a waveform. */
export const CHAT_VOICE_WAVEFORM_MAX = 64;
/** A transcription of at least this many words is long enough to be summarised. */
export const CHAT_VOICE_SUMMARY_MIN_WORDS = 40;

export const ChatVoiceStatus = z.enum(['pending', 'done', 'failed', 'unavailable']);
export type ChatVoiceStatus = z.infer<typeof ChatVoiceStatus>;

/**
 * The transcription of a voice note. `text` is set once `done` (in the language of the note); `unavailable`: no
 * transcription service, or the sender's AI quota, when the note was sent. `summary`: the cached summary, shared
 * by every member.
 */
export const ChatVoiceTranscript = z.object({
  status: ChatVoiceStatus,
  text: z.string().nullable(),
  language: z.string().nullable(),
  words: z.number().int().nonnegative(),
  summary: z.string().nullable(),
});
export type ChatVoiceTranscript = z.infer<typeof ChatVoiceTranscript>;

/** What makes a file of a message a voice note: its length, the bars of its player and its transcription. */
export const ChatVoice = z.object({
  durationMs: z.number().int().min(1).max(CHAT_VOICE_MAX_MS),
  waveform: z.array(z.number().int().min(0).max(100)).min(1).max(CHAT_VOICE_WAVEFORM_MAX),
  transcript: ChatVoiceTranscript,
});
export type ChatVoice = z.infer<typeof ChatVoice>;

/** The speech-to-text service of the instance, as an admin reads it. Never the key. */
export const ChatTranscriptionSettings = z.object({
  /** The address the admin saved (https, public host); null: none. */
  baseUrl: z.string().nullable(),
  /** The model the admin saved; null: `defaultModel`. */
  model: z.string().nullable(),
  /** A key is stored. The key itself is never sent back. */
  hasKey: z.boolean(),
  defaultModel: z.string(),
  /** Where the service in force comes from; null: none. */
  via: z.enum(['own', 'environment', 'instance']).nullable(),
  /** Voice notes are transcribed. */
  ready: z.boolean(),
});
export type ChatTranscriptionSettings = z.infer<typeof ChatTranscriptionSettings>;

export const ChatTranscriptionPatch = z.object({
  baseUrl: z.string().max(2000).nullable().optional(),
  model: z.string().max(200).nullable().optional(),
  /** Write only. null or an empty string deletes the stored key. */
  apiKey: z.string().max(4000).nullable().optional(),
});
export type ChatTranscriptionPatch = z.infer<typeof ChatTranscriptionPatch>;

const NotFound = CodedErrorBody;

export const chatVoiceRoutes = defineRoutes([
  {
    id: 'chat.summarizeVoice',
    method: 'POST',
    path: '/api/chat/conversations/:id/attachments/:attachmentId/summary',
    auth: 'session',
    params: z.object({ id: uuid, attachmentId: uuid }),
    responses: {
      200: z.object({ summary: z.string(), transcript: ChatVoiceTranscript }),
      400: ErrorBody,
      401: ErrorBody,
      403: CodedErrorBody,
      404: NotFound,
      409: CodedErrorBody,
      429: CodedErrorBody,
      502: CodedErrorBody,
    },
    spec: `${SPEC}#chatsummarizevoice`,
  },
  {
    id: 'chatAdmin.getTranscription',
    method: 'GET',
    path: '/api/admin/chat/transcription',
    auth: 'session',
    responses: { 200: ChatTranscriptionSettings, 401: ErrorBody, 403: ErrorBody },
    spec: `${SPEC}#chatadmingettranscription`,
  },
  {
    id: 'chatAdmin.updateTranscription',
    method: 'PUT',
    path: '/api/admin/chat/transcription',
    auth: 'session',
    body: ChatTranscriptionPatch,
    responses: { 200: ChatTranscriptionSettings, 400: CodedErrorBody, 401: ErrorBody, 403: ErrorBody },
    spec: `${SPEC}#chatadminupdatetranscription`,
  },
]);
