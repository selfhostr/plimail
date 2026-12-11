// A move to a folder of another account (`mail.bulkMoveToAccount`). IMAP cannot move between servers: the server
// copies each message, checks the copy, then removes the original, one message at a time. So the ids go in small
// requests, one after the other, and the notice counts them as they come back.
import { cm } from './strings.ts';

/** Where messages go: a folder of one of the user's accounts. */
export type MoveTarget = { accountId: string; path: string; label: string };

/** Ids per request: a few messages, so the count moves and one request never holds many raw messages. */
export const CHUNK = 5;

export type ChunkAnswer = { moved: string[]; failed: Array<{ id: string; reason: string }> };

export type CrossMoveResult = {
  moved: string[];
  failed: Array<{ id: string; reason: string }>;
  /** Not sent, or sent without an answer, after a request failed: the server may or may not have moved them. */
  stopped: string[];
};

/** Sends `ids` in requests of `CHUNK`, one after the other; stops at the first request that fails. */
export async function sendInChunks(
  ids: readonly string[],
  send: (chunk: string[]) => Promise<ChunkAnswer>,
  onProgress: (done: number, total: number) => void,
): Promise<CrossMoveResult> {
  const out: CrossMoveResult = { moved: [], failed: [], stopped: [] };
  for (let i = 0; i < ids.length; i += CHUNK) {
    const chunk = ids.slice(i, i + CHUNK);
    let answer: ChunkAnswer;
    try {
      answer = await send(chunk);
    } catch {
      out.stopped.push(...ids.slice(i));
      break;
    }
    const moved = new Set(answer.moved);
    const failed = new Map(answer.failed.map((f) => [f.id, f.reason]));
    for (const id of chunk) {
      if (moved.has(id)) out.moved.push(id);
      // An id the server did not answer for did not move.
      else out.failed.push({ id, reason: failed.get(id) ?? 'unanswered' });
    }
    onProgress(Math.min(i + CHUNK, ids.length), ids.length);
  }
  return out;
}

/** The final notice: what moved, then each kind of failure. An error when anything did not move. */
export function summary(result: CrossMoveResult, where: string): { text: string; tone: 'info' | 'error' } {
  const count = (reasons: readonly string[]) =>
    result.failed.filter((f) => reasons.includes(f.reason)).length;
  const inBoth = count(['source_kept']);
  const maybeBoth = count(['not_verified']);
  const noId = count(['no_message_id']);
  const notMoved = result.failed.length - inBoth - maybeBoth - noId;
  const parts: string[] = [];
  if (result.moved.length > 0) parts.push(cm.done(result.moved.length, where));
  if (inBoth > 0) parts.push(cm.inBoth(inBoth));
  if (maybeBoth > 0) parts.push(cm.maybeBoth(maybeBoth));
  if (noId > 0) parts.push(cm.noMessageId(noId));
  if (notMoved > 0) parts.push(cm.notMoved(notMoved));
  if (result.stopped.length > 0) parts.push(cm.stopped(result.stopped.length));
  const clean = result.failed.length === 0 && result.stopped.length === 0;
  return { text: parts.join(' '), tone: clean ? 'info' : 'error' };
}
