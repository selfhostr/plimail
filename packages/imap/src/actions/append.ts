import { ActionError, type WithClient } from './types.ts';

export type AppendResult = { uid: number | null; folder: string };

function rawMessageId(raw: Uint8Array): string | null {
  const head = Buffer.from(raw.subarray(0, Math.min(raw.length, 16_384))).toString('latin1');
  const headers = head.split(/\r?\n\r?\n/, 1)[0] ?? '';
  const match = /^message-id:[ \t]*(<[^>\r\n]+>)/im.exec(headers.replace(/\r?\n[ \t]+/g, ' '));
  return match?.[1] ?? null;
}

/**
 * APPEND (Sent and Drafts copies). Returns the new UID: from APPENDUID, else (no UIDPLUS) the one message that
 * carries the Message-ID we just wrote; null when that is not unambiguous. `false` throws.
 */
export async function appendMessage(
  withClient: WithClient,
  accountId: string,
  folder: string,
  raw: Uint8Array,
  flags: readonly string[] = ['\\Seen'],
): Promise<AppendResult> {
  return withClient(accountId, async (client) => {
    const res = await client.append(folder, Buffer.from(raw), [...flags]);
    if (!res) throw new ActionError('append_failed', `APPEND to ${folder} failed`);
    if (res.uid) return { uid: res.uid, folder: res.destination };
    const id = rawMessageId(raw);
    if (!id) return { uid: null, folder: res.destination };
    const lock = await client.getMailboxLock(res.destination);
    try {
      const hits = await client.search({ header: { 'message-id': id } }, { uid: true });
      return {
        uid: Array.isArray(hits) && hits.length === 1 ? (hits[0] ?? null) : null,
        folder: res.destination,
      };
    } finally {
      lock.release();
    }
  });
}
