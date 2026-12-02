import { connect, labUser, OtherClient } from '@plimail/lab';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ReadOnlyError, readOnlyWithClient, type WithClient } from '../src/index.ts';

// A mailbox of this file's own: the test compares the whole INBOX before and after.
const lease = labUser('readonly');
const USER = lease.user;
const raw = (id: string) =>
  `Message-ID: <${id}>\r\nFrom: a@lab.test\r\nTo: b@lab.test\r\nSubject: ro\r\nDate: Tue, 01 Dec 2026 10:00:00 +0000\r\n\r\nbody\r\n`;

describe('read-only IMAP on Dovecot', () => {
  let other: OtherClient;
  let uid = 0;
  const plain: WithClient = async (_a, fn) => {
    const c = await connect({ user: USER });
    try {
      return await fn(c);
    } finally {
      c.close();
    }
  };
  const ro = readOnlyWithClient(plain);
  const state = () =>
    plain('a', async (c) => {
      const lock = await c.getMailboxLock('INBOX');
      try {
        const msgs = await c.fetchAll('1:*', { uid: true, flags: true });
        return JSON.stringify(
          msgs.map((m) => [m.uid, [...(m.flags ?? [])].filter((f) => f !== '\\Recent').sort()]),
        );
      } finally {
        lock.release();
      }
    });

  beforeAll(async () => {
    other = await OtherClient.open({ user: USER });
    uid = await other.add('INBOX', raw(`ro.${Date.now()}@lab.test`));
  });
  afterAll(async () => {
    await other.close();
    await lease.dispose();
  });

  it('fetches, but refuses STORE, MOVE and APPEND before the server sees them', async () => {
    const before = await state();
    await ro('a', async (c) => {
      const lock = await c.getMailboxLock('INBOX');
      try {
        expect(c.mailbox !== false && c.mailbox.readOnly).toBe(true);
        const m = await c.fetchOne(String(uid), { uid: true, flags: true, source: true }, { uid: true });
        expect(m !== false && m.uid).toBe(uid);
        await expect(c.messageFlagsAdd(String(uid), ['\\Seen'], { uid: true })).rejects.toBeInstanceOf(
          ReadOnlyError,
        );
        await expect(c.messageMove(String(uid), 'Trash', { uid: true })).rejects.toBeInstanceOf(
          ReadOnlyError,
        );
        await expect(c.messageDelete(String(uid), { uid: true })).rejects.toBeInstanceOf(ReadOnlyError);
        await expect(c.append('INBOX', raw('x@lab.test'))).rejects.toBeInstanceOf(ReadOnlyError);
        await expect(c.mailboxCreate('ro-nope')).rejects.toBeInstanceOf(ReadOnlyError);
      } finally {
        lock.release();
      }
    });
    expect(await state()).toBe(before);
  });
});
