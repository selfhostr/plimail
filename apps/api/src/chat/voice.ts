// Voice notes of the team chat (specs/api/chat-voice.md, migration 0083): what the upload checks, the rows that
// say how long a note is and what was said in it, and the summary cache. Every query is bounded by the org the
// route read for the caller; the routes check the caller is a member of the conversation first.
import {
  CHAT_VOICE_MAX_MS,
  CHAT_VOICE_SUMMARY_MIN_WORDS,
  CHAT_VOICE_WAVEFORM_MAX,
  type ChatVoice,
  type ChatVoiceTranscript,
} from '@plimail/contract';
import type { Database } from '@plimail/core';
import { sql } from 'kysely';

/** A note still `pending` after this long was lost with its process: it is reported failed. */
export const PENDING_LOST_MS = 10 * 60_000;

/** The container of an audio file read from its first bytes, as the type it is stored and served under. */
export function sniffAudio(data: Uint8Array): string | null {
  const b = data;
  if (b.length < 12) return null;
  // EBML header: WebM (what MediaRecorder gives on Chrome and Firefox) and Matroska.
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return 'audio/webm';
  // ISO base media: `ftyp` at 4 (MP4, M4A: what Safari records).
  if (b[4] === 0x66 && b[5] === 0x74 && b[6] === 0x79 && b[7] === 0x70) return 'audio/mp4';
  if (b[0] === 0x4f && b[1] === 0x67 && b[2] === 0x67 && b[3] === 0x53) return 'audio/ogg';
  // MP3: an ID3 tag, or an MPEG audio frame sync (not the 0xFFFx of AAC ADTS, layer bits 00 are reserved).
  if (b[0] === 0x49 && b[1] === 0x44 && b[2] === 0x33) return 'audio/mpeg';
  if (b[0] === 0xff && ((b[1] as number) & 0xe0) === 0xe0 && ((b[1] as number) & 0x06) !== 0)
    return 'audio/mpeg';
  return null;
}

export type VoiceMeta = { durationMs: number; waveform: number[] };

/** The `X-Voice-*` headers of an upload; null when they are not a valid voice note. */
export function parseVoiceHeaders(duration: string, waveform: string | undefined): VoiceMeta | null {
  if (!/^\d{1,6}$/.test(duration)) return null;
  const durationMs = Number(duration);
  if (durationMs < 1 || durationMs > CHAT_VOICE_MAX_MS) return null;
  if (!waveform || !/^\d{1,3}(,\d{1,3}){0,63}$/.test(waveform)) return null;
  const points = waveform.split(',').map(Number);
  if (points.length > CHAT_VOICE_WAVEFORM_MAX || points.some((p) => p > 100)) return null;
  return { durationMs, waveform: points };
}

type VoiceRow = {
  attachment_id: string;
  duration_ms: number;
  waveform: number[];
  status: ChatVoiceTranscript['status'];
  transcript: string | null;
  language: string | null;
  words: number;
  summary: string | null;
  lost: boolean;
};

const voiceOf = (r: VoiceRow): ChatVoice => ({
  durationMs: r.duration_ms,
  waveform: r.waveform.map(Number),
  transcript: transcriptOf(r),
});

function transcriptOf(
  r: Pick<VoiceRow, 'status' | 'transcript' | 'language' | 'words' | 'summary' | 'lost'>,
): ChatVoiceTranscript {
  const done = r.status === 'done';
  return {
    status: r.status === 'pending' && r.lost ? 'failed' : r.status,
    text: done ? (r.transcript ?? '') : null,
    language: done ? r.language : null,
    words: done ? r.words : 0,
    summary: done ? r.summary : null,
  };
}

const lostSince = (now: Date) => new Date(now.getTime() - PENDING_LOST_MS);

const COLUMNS = (
  now: Date,
) => sql`attachment_id, duration_ms, waveform, status, transcript, language, words, summary,
  (status = 'pending' AND updated_at < ${lostSince(now)}) AS lost`;

/** Records the note of a freshly stored file (inside the upload's transaction). */
export async function insertVoice(
  trx: Database,
  orgId: string,
  conversationId: string,
  attachmentId: string,
  meta: VoiceMeta,
): Promise<ChatVoice> {
  const { rows } = await sql<VoiceRow>`
    INSERT INTO chat_voice_notes (attachment_id, org_id, conversation_id, duration_ms, waveform)
    VALUES (${attachmentId}::uuid, ${orgId}::uuid, ${conversationId}::uuid, ${meta.durationMs},
      ${meta.waveform}::smallint[])
    RETURNING attachment_id, duration_ms, waveform, status, transcript, language, words, summary,
      false AS lost`.execute(trx);
  return voiceOf(rows[0] as VoiceRow);
}

/** The voice notes among these files, by attachment id. */
export async function voicesOf(
  db: Database,
  orgId: string,
  attachmentIds: readonly string[],
  now: Date = new Date(),
): Promise<Map<string, ChatVoice>> {
  const out = new Map<string, ChatVoice>();
  if (attachmentIds.length === 0) return out;
  const { rows } = await sql<VoiceRow>`
    SELECT ${COLUMNS(now)} FROM chat_voice_notes
    WHERE org_id = ${orgId}::uuid AND attachment_id = ANY(${[...attachmentIds]}::uuid[])`.execute(db);
  for (const r of rows) out.set(r.attachment_id, voiceOf(r));
  return out;
}

export type VoiceTarget = {
  attachmentId: string;
  messageId: string;
  conversationId: string;
  durationMs: number;
  transcript: ChatVoiceTranscript;
  /** The sender, whose quota a transcription uses. */
  uploadedBy: string | null;
};

/** The voice notes of a sent message, with what the jobs need. */
export async function voiceNotesOfMessage(
  db: Database,
  orgId: string,
  messageId: string,
): Promise<VoiceTarget[]> {
  const { rows } = await sql<
    VoiceRow & { message_id: string; conversation_id: string; uploaded_by: string | null }
  >`
    SELECT v.attachment_id, v.duration_ms, v.waveform, v.status, v.transcript, v.language, v.words, v.summary,
      false AS lost, a.message_id, a.conversation_id, a.uploaded_by
    FROM chat_voice_notes v JOIN chat_attachments a ON a.id = v.attachment_id
    WHERE a.org_id = ${orgId}::uuid AND a.message_id = ${messageId}::uuid
    ORDER BY a.created_at, a.id`.execute(db);
  return rows.map((r) => ({
    attachmentId: r.attachment_id,
    messageId: r.message_id,
    conversationId: r.conversation_id,
    durationMs: r.duration_ms,
    transcript: transcriptOf(r),
    uploadedBy: r.uploaded_by,
  }));
}

/** Moves a note to a status (`pending` when queued, `unavailable` at once); dates it for the 10-minute rule. */
export async function setVoiceStatus(
  db: Database,
  orgId: string,
  attachmentId: string,
  status: 'pending' | 'unavailable' | 'failed',
  now: Date,
): Promise<ChatVoiceTranscript | null> {
  const { rows } = await sql<VoiceRow>`
    UPDATE chat_voice_notes SET status = ${status}, updated_at = ${now}
    WHERE attachment_id = ${attachmentId}::uuid AND org_id = ${orgId}::uuid
    RETURNING ${COLUMNS(now)}`.execute(db);
  return rows[0] ? transcriptOf(rows[0]) : null;
}

export async function setVoiceDone(
  db: Database,
  orgId: string,
  attachmentId: string,
  text: string,
  language: string | null,
  words: number,
  now: Date,
): Promise<ChatVoiceTranscript | null> {
  const { rows } = await sql<VoiceRow>`
    UPDATE chat_voice_notes SET status = 'done', transcript = ${text}, language = ${language}, words = ${words},
      updated_at = ${now}
    WHERE attachment_id = ${attachmentId}::uuid AND org_id = ${orgId}::uuid
    RETURNING ${COLUMNS(now)}`.execute(db);
  return rows[0] ? transcriptOf(rows[0]) : null;
}

/** The note of a sent file of this conversation, with its text for the summary; null: not a voice note of it. */
export async function voiceForSummary(
  db: Database,
  orgId: string,
  conversationId: string,
  attachmentId: string,
  now: Date = new Date(),
): Promise<{ transcript: ChatVoiceTranscript } | null> {
  const { rows } = await sql<VoiceRow>`
    SELECT ${COLUMNS(now)} FROM chat_voice_notes v
    WHERE v.attachment_id = ${attachmentId}::uuid AND v.org_id = ${orgId}::uuid
      AND v.conversation_id = ${conversationId}::uuid
      AND EXISTS (SELECT 1 FROM chat_attachments a WHERE a.id = v.attachment_id AND a.message_id IS NOT NULL)`.execute(
    db,
  );
  return rows[0] ? { transcript: transcriptOf(rows[0]) } : null;
}

/** The first summary of a note stays: a slower one does not take its place. */
export async function saveSummary(
  db: Database,
  orgId: string,
  attachmentId: string,
  summary: string,
): Promise<void> {
  await sql`UPDATE chat_voice_notes SET summary = ${summary}
    WHERE attachment_id = ${attachmentId}::uuid AND org_id = ${orgId}::uuid AND status = 'done'
      AND summary IS NULL`.execute(db);
}

/** The audio of a note for the transcription job (no membership check: the job was queued by a member's send). */
export async function audioOf(
  db: Database,
  orgId: string,
  attachmentId: string,
): Promise<{ data: Buffer; contentType: string; filename: string } | null> {
  const { rows } = await sql<{ data: Buffer; content_type: string; filename: string }>`
    SELECT data, content_type, filename FROM chat_attachments
    WHERE id = ${attachmentId}::uuid AND org_id = ${orgId}::uuid AND message_id IS NOT NULL`.execute(db);
  const r = rows[0];
  return r ? { data: Buffer.from(r.data), contentType: r.content_type, filename: r.filename } : null;
}

/** Whether a transcription is long enough for a summary. */
export const longEnough = (t: ChatVoiceTranscript): boolean => t.words >= CHAT_VOICE_SUMMARY_MIN_WORDS;

/** The message a voice note was sent with. */
export async function messageIdOfVoice(
  db: Database,
  orgId: string,
  attachmentId: string,
): Promise<string | null> {
  const { rows } = await sql<{ message_id: string | null }>`
    SELECT message_id FROM chat_attachments WHERE id = ${attachmentId}::uuid AND org_id = ${orgId}::uuid`.execute(
    db,
  );
  return rows[0]?.message_id ?? null;
}
