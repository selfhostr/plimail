// The background transcription of voice notes (specs/api/chat-voice.md#transcription). Started after the answer
// to chat.send; one job per note, one at a time per sender (the next waits its turn in this process), each
// charged to the sender's AI quota and aborted at shutdown with the other AI runs. A failure is logged without the
// audio or the text, stored as `failed` and pushed to the conversation.
import type { ChatAttachment, ChatMessage, ChatVoiceTranscript, WsServerEvent } from '@plimail/contract';
import { AI_OFF } from '../ai/config.ts';
import { AiFailure } from '../ai/errors.ts';
import { effectiveInstance, loadInstance } from '../ai/instance.ts';
import { loadAiState } from '../ai/store.ts';
import { countWords, transcribeNote } from '../ai/transcribe.ts';
import { loadTranscription, type Resolved, resolveTranscription } from '../ai/transcription.ts';
import type { RateLimiter } from '../auth/limits.ts';
import type { AppDeps } from '../env.ts';
import { conversationMemberIds } from './store.ts';
import { audioOf, setVoiceDone, setVoiceStatus, type VoiceTarget, voiceNotesOfMessage } from './voice.ts';

const HOUR_MS = 3_600_000;
/** What counts as one question of the sender's day (ai/budget.ts): some ten minutes of the lowest voice there is. */
const BYTES_PER_QUESTION = 500_000;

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

/**
 * The units of the sender's hourly AI quota a note costs: one per started megabyte. Its length is only what the recorder
 * says, its size is what the service is given; five minutes of any of our recorders are a few megabytes.
 */
const unitsOf = (note: { size: number }): number => Math.max(1, Math.ceil(note.size / (1024 * 1024)));

/** Takes the units of the quota, all of them or none. */
function charge(limiter: RateLimiter, key: string, units: number, perHour: number): boolean {
  for (let taken = 1; taken <= units; taken++) {
    if (!limiter.consume(key, perHour, HOUR_MS).limited) continue;
    for (; taken > 0; taken--) limiter.release(key);
    return false;
  }
  return units > 0;
}

/**
 * Counts a note against the quotas of its sender, and gives the units it took of their hour. 0 when it is not to be
 * transcribed: an administrator turned AI off for them, or they used up their hour or their day.
 */
async function takeQuota(deps: AppDeps, userId: string, note: { size: number }): Promise<number> {
  const services = deps.ai;
  if (!services || !(await loadAiState(deps.db, userId)).allowed) return 0;
  const { dailyLimit } = effectiveInstance(services.config, await loadInstance(deps.db, deps.log));
  if (services.budget.wait(userId, dailyLimit) > 0) return 0;
  const perHour = services.config.runsPerHour;
  // A quota smaller than one note still lets one through.
  const units = Math.min(unitsOf(note), perHour);
  if (!charge(services.limiter, `ai:${userId}`, units, perHour)) return 0;
  services.budget.charge(userId, Math.ceil(note.size / BYTES_PER_QUESTION));
  return units;
}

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
  note: VoiceTarget,
  /** The units of quota it took. */
  units: number,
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
    // The quota goes back: nothing was transcribed. Not after a service that took too long: it has done the work.
    if (note.uploadedBy && !(err instanceof AiFailure && err.timedOut)) {
      for (let i = 0; i < units; i++) services?.limiter.release(`ai:${note.uploadedBy}`);
    }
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
 * message with their status as the members should first see it: `unavailable` when there is no service, when AI is
 * off for the sender or their quota is used up, `pending` otherwise. Never throws (a failure here must not fail the send).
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
      const units = resolved !== null && sender !== null ? await takeQuota(deps, sender, note) : 0;
      const usable = units > 0;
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
        const next = prev.then(() => runJob(deps, notify, orgId, note, units));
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
