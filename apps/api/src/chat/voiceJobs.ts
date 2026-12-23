// The background transcription of voice notes (specs/api/chat-voice.md#transcription). Started after the answer
// to chat.send; one job per note, one at a time per sender (the next waits its turn in this process), each
// charged to the sender's AI quota and aborted at shutdown with the other AI runs. A failure is logged without the
// audio or the text, stored as `failed` and pushed to the conversation.
import type { ChatAttachment, ChatMessage, ChatVoiceTranscript, WsServerEvent } from '@plimail/contract';
import { AI_OFF } from '../ai/config.ts';
import { loadInstance } from '../ai/instance.ts';
import { countWords, transcribeNote } from '../ai/transcribe.ts';
import { loadTranscription, type Resolved, resolveTranscription } from '../ai/transcription.ts';
import type { AppDeps } from '../env.ts';
import { conversationMemberIds } from './store.ts';
import { audioOf, setVoiceDone, setVoiceStatus, voiceNotesOfMessage } from './voice.ts';

const HOUR_MS = 3_600_000;

/** The speech-to-text service in force now, or null (none set up, or no AI services in this app). */
export async function transcriptionNow(deps: AppDeps): Promise<Resolved | null> {
  const cfg = deps.ai?.config ?? AI_OFF;
  const [own, inst] = await Promise.all([
    loadTranscription(deps.db, deps.log),
    loadInstance(deps.db, deps.log),
  ]);
  return resolveTranscription(cfg, own, inst, deps.config.encryptionKey, deps.log);
}

type Notify = (userIds: Iterable<string>, event: WsServerEvent) => void;

/** Per sender: the end of the last job queued, so the next one starts after it. */
const tails = new Map<string, Promise<void>>();

async function pushTranscript(
  deps: AppDeps,
  notify: Notify,
  orgId: string,
  conversationId: string,
  messageId: string,
  attachmentId: string,
  transcript: ChatVoiceTranscript,
): Promise<void> {
  const members = await conversationMemberIds(deps.db, orgId, conversationId);
  notify(members, { type: 'chat', kind: 'voice', conversationId, messageId, attachmentId, transcript });
}

async function runJob(
  deps: AppDeps,
  notify: Notify,
  orgId: string,
  note: { attachmentId: string; messageId: string; conversationId: string; uploadedBy: string | null },
): Promise<void> {
  const services = deps.ai;
  const fail = async () => {
    const t = await setVoiceStatus(deps.db, orgId, note.attachmentId, 'failed', new Date());
    if (t)
      await pushTranscript(deps, notify, orgId, note.conversationId, note.messageId, note.attachmentId, t);
  };
  const run = new AbortController();
  const untrack = services?.runs.track(run) ?? (() => {});
  try {
    const resolved = await transcriptionNow(deps);
    const audio = await audioOf(deps.db, orgId, note.attachmentId);
    if (!services || !resolved || !audio) throw new Error('no service or no audio');
    const out = await transcribeNote(
      services.http,
      resolved.target,
      resolved.fallback,
      { data: audio.data, contentType: audio.contentType },
      run.signal,
    );
    if (out.left) {
      deps.log.warn(
        {
          model: resolved.target.model,
          fallback: out.model,
          contentType: audio.contentType,
          reason: out.left,
        },
        'the transcription model gave no text for a voice note; another one answered',
      );
    }
    const t = await setVoiceDone(
      deps.db,
      orgId,
      note.attachmentId,
      out.text,
      out.language,
      countWords(out.text),
      new Date(),
    );
    if (t)
      await pushTranscript(deps, notify, orgId, note.conversationId, note.messageId, note.attachmentId, t);
  } catch (err) {
    // The quota unit goes back: nothing was transcribed.
    if (note.uploadedBy) services?.limiter.release(`ai:${note.uploadedBy}`);
    deps.log.warn(
      { err: err instanceof Error ? err.message : 'unknown', attachmentId: note.attachmentId },
      'voice note transcription failed',
    );
    await fail().catch((e: unknown) => deps.log.warn({ err: e }, 'voice note status not saved'));
  } finally {
    untrack();
  }
}

/**
 * Decides what becomes of the voice notes of a just-sent message and queues the transcriptions. Returns the
 * message with their status as the members should first see it: `unavailable` when there is no service or the
 * sender's AI quota is used up, `pending` otherwise. Never throws (a failure here must not fail the send).
 */
export async function queueVoiceNotes(
  deps: AppDeps,
  notify: Notify,
  orgId: string,
  message: ChatMessage,
): Promise<ChatMessage> {
  if (!message.attachments.some((a) => a.voice)) return message;
  try {
    const notes = await voiceNotesOfMessage(deps.db, orgId, message.id);
    const resolved = deps.ai ? await transcriptionNow(deps) : null;
    const status = new Map<string, ChatVoiceTranscript>();
    for (const note of notes) {
      const sender = note.uploadedBy;
      let usable = resolved !== null && deps.ai !== undefined && sender !== null;
      if (usable && deps.ai && sender) {
        const quota = deps.ai.limiter.consume(`ai:${sender}`, deps.ai.config.runsPerHour, HOUR_MS);
        usable = !quota.limited;
      }
      const t = await setVoiceStatus(
        deps.db,
        orgId,
        note.attachmentId,
        usable ? 'pending' : 'unavailable',
        new Date(),
      );
      if (t) status.set(note.attachmentId, t);
      if (usable && sender) {
        const prev = tails.get(sender) ?? Promise.resolve();
        const next = prev.then(() => runJob(deps, notify, orgId, note));
        tails.set(sender, next);
        void next.finally(() => {
          if (tails.get(sender) === next) tails.delete(sender);
        });
      }
    }
    const attachments: ChatAttachment[] = message.attachments.map((a) => {
      const t = status.get(a.id);
      return a.voice && t ? { ...a, voice: { ...a.voice, transcript: t } } : a;
    });
    return { ...message, attachments };
  } catch (err) {
    deps.log.warn({ err: err instanceof Error ? err.message : 'unknown' }, 'voice notes not queued');
    return message;
  }
}
