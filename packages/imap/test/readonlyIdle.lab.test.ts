import { connect, lab, labUser, OtherClient } from '@plimail/lab';
import { ImapFlow, type ImapFlowOptions } from 'imapflow';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type ConnEvent, ConnectionManager, readOnlyClient } from '../src/index.ts';

// A mailbox of this file's own: the test reads the `\Recent` flag, which any other session that SELECTs
// INBOX would take.
const lease = labUser('roidle');
const USER = lease.user;
const raw = (id: string) =>
  `Message-ID: <${id}>\r\nFrom: a@lab.test\r\nTo: b@lab.test\r\nSubject: roidle\r\nDate: Tue, 01 Dec 2026 10:00:00 +0000\r\n\r\nbody\r\n`;

async function until(cond: () => boolean, timeoutMs: number, what: string): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

/** The UIDs of INBOX that still carry `\Recent`, read over a session that only EXAMINEs. */
async function recentUids(): Promise<number[]> {
  const c = await connect({ user: USER });
  try {
    const lock = await c.getMailboxLock('INBOX', { readOnly: true });
    try {
      const msgs = await c.fetchAll('1:*', { uid: true, flags: true });
      return msgs.filter((m) => m.flags?.has('\\Recent')).map((m) => m.uid);
    } finally {
      lock.release();
    }
  } finally {
    await c.logout().catch(() => {});
  }
}

/** A manager on the lab, idling on INBOX; its tick does what the engine's does with the session. */
async function idling(readOnly: boolean) {
  const events: ConnEvent[] = [];
  const seen: Array<{ path: string; readOnly: boolean }> = [];
  const m = new ConnectionManager({
    credentials: async () => ({
      host: lab.host,
      port: lab.imap.port,
      secure: false,
      user: USER,
      pass: lab.password,
    }),
    policy: { allowInsecureTls: true, allowPrivateHosts: true },
    createClient: (o: ImapFlowOptions) => new ImapFlow(o),
    tick: async ({ client }) => {
      const own = readOnly ? readOnlyClient(client) : client;
      const lock = await own.getMailboxLock('INBOX');
      try {
        if (client.mailbox)
          seen.push({ path: client.mailbox.path, readOnly: client.mailbox.readOnly === true });
        await own.fetchAll('1:*', { uid: true, flags: true });
      } finally {
        lock.release();
      }
    },
    timings: { idleProbeMs: 0 },
    readOnly,
  });
  m.on((e) => events.push(e));
  await expect(m.start('a')).resolves.toBe(true);
  await until(() => m.health('a').idling === true, 10_000, 'IDLE');
  return { m, events, seen };
}

describe('IMAP_READ_ONLY: the IDLE session on Dovecot', () => {
  let other: OtherClient;

  beforeAll(async () => {
    other = await OtherClient.open({ user: USER });
  });
  afterAll(async () => {
    await other.close();
    await lease.dispose();
  });

  it('EXAMINEs INBOX, still hears new mail, and leaves \\Recent to the next client', async () => {
    const before = await other.add('INBOX', raw(`roidle.a.${Date.now()}@lab.test`));
    expect(await recentUids()).toContain(before);

    const { m, events, seen } = await idling(true);
    try {
      // the server answered [READ-ONLY]: EXAMINE, not SELECT
      expect(seen[0]).toEqual({ path: 'INBOX', readOnly: true });
      const during = await other.add('INBOX', raw(`roidle.b.${Date.now()}@lab.test`));
      await until(() => events.some((e) => e.type === 'exists_hint'), 10_000, 'IDLE to report the new mail');
      await until(() => seen.length >= 2, 10_000, 'the new-mail tick');
      expect(seen.every((s) => s.readOnly)).toBe(true);
      // neither message lost \Recent: the shadow session changed nothing on the server
      expect(await recentUids()).toEqual(expect.arrayContaining([before, during]));
    } finally {
      await m.shutdown();
    }
  });

  it('control: a read-write manager SELECTs INBOX and takes \\Recent', async () => {
    const uid = await other.add('INBOX', raw(`roidle.c.${Date.now()}@lab.test`));
    expect(await recentUids()).toContain(uid);
    const { m, seen } = await idling(false);
    try {
      expect(seen[0]).toEqual({ path: 'INBOX', readOnly: false });
    } finally {
      await m.shutdown();
    }
    expect(await recentUids()).not.toContain(uid);
  });
});
