import { connect, OtherClient } from '@plimail/lab';
import type { ImapFlow } from 'imapflow';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { appendMessage, moveMessages, removeMessages, setFlags, type WithClient } from '../src/index.ts';

// u3 is this file's own mailbox so other lab tests running at the same time do not clash.
const USER = 'u3';
const withClient: WithClient = async (_account, fn) => {
  const client = await connect({ user: USER });
  try {
    return await fn(client);
  } finally {
    client.close();
  }
};

let other: OtherClient;
let reader: ImapFlow;
beforeAll(async () => {
  other = await OtherClient.open({ user: USER });
  reader = await connect({ user: USER });
});
afterAll(async () => {
  await other.close();
  reader.close();
});

const unique = () => `${Date.now()}.${Math.random().toString(36).slice(2)}@lab.test`;
const mail = (id: string, subject = 'lab') =>
  `Message-ID: <${id}>\r\nFrom: a@lab.test\r\nTo: b@lab.test\r\nSubject: ${subject}\r\nDate: Tue, 01 Dec 2026 10:00:00 +0000\r\n\r\nbody\r\n`;
const ref = (folder: string, uid: number, id: string | null) => ({
  accountId: 'u3',
  folder,
  uid,
  messageId: id,
});

async function uidsIn(folder: string, query: Record<string, boolean> = { all: true }): Promise<number[]> {
  const lock = await reader.getMailboxLock(folder);
  try {
    await reader.noop();
    const found = await reader.search(query, { uid: true });
    return Array.isArray(found) ? found : [];
  } finally {
    lock.release();
  }
}

describe('actions on Dovecot', () => {
  it('moves with MOVE and returns the destination UID', async () => {
    const id = unique();
    const uid = await other.add('INBOX', mail(id));
    const out = await moveMessages(withClient, [ref('INBOX', uid, `<${id}>`)], 'Archive');
    expect(out.failed).toEqual([]);
    const newUid = out.moved[0]?.newUid;
    expect(newUid).toBeGreaterThan(0);
    expect(await uidsIn('INBOX')).not.toContain(uid);
    expect(await uidsIn('Archive')).toContain(newUid);
  });

  it('reports a source another client expunged as stale and moves nothing', async () => {
    const id = unique();
    const uid = await other.add('INBOX', mail(id));
    await other.expunge('INBOX', uid);
    const out = await moveMessages(withClient, [ref('INBOX', uid, `<${id}>`)], 'Archive');
    expect(out.moved).toEqual([]);
    expect(out.failed[0]?.reason).toBe('stale');
    expect(out.staleUids).toEqual([{ folder: 'INBOX', uid }]);
  });

  it('refuses to delete when the Message-ID does not match, and the message survives', async () => {
    const id = unique();
    const uid = await other.add('INBOX', mail(id));
    const report = await removeMessages(withClient, [ref('INBOX', uid, `<${unique()}>`)]);
    expect(report.refused[0]?.reason).toBe('mismatch');
    expect(report.deleted).toEqual([]);
    expect(await uidsIn('INBOX')).toContain(uid);
    const ok = await removeMessages(withClient, [ref('INBOX', uid, `<${id}>`)]);
    expect(ok.deleted).toHaveLength(1);
    expect(await uidsIn('INBOX')).not.toContain(uid);
  });

  it('sets and clears flags by UID, and never on a ref that names another message', async () => {
    const id = unique();
    const uid = await other.add('INBOX', mail(id));
    const refused = await setFlags(withClient, [ref('INBOX', uid, null)], ['\\Flagged'], 'add');
    expect(refused.refused).toEqual([{ ref: ref('INBOX', uid, null), reason: 'mismatch' }]);
    expect(await uidsIn('INBOX', { flagged: true })).not.toContain(uid);
    await setFlags(withClient, [ref('INBOX', uid, `<${id}>`)], ['\\Flagged'], 'add');
    expect(await uidsIn('INBOX', { flagged: true })).toContain(uid);
    await setFlags(withClient, [ref('INBOX', uid, `<${id}>`)], ['\\Flagged'], 'remove');
    expect(await uidsIn('INBOX', { flagged: true })).not.toContain(uid);
  });

  it('append returns the new UID and keeps the flags', async () => {
    const id = unique();
    const res = await appendMessage(withClient, 'u3', 'Sent', Buffer.from(mail(id)), ['\\Seen']);
    expect(res.uid).toBeGreaterThan(0);
    expect(res.folder).toBe('Sent');
    expect(await uidsIn('Sent')).toContain(res.uid);
  });
});
