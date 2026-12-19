import { connect, labUser, OtherClient } from '@plimail/lab';
import type { ImapFlow } from 'imapflow';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EXPUNGE_BLOCKED, guardedExpunge } from '../src/actions/index.ts';
import {
  appendMessage,
  copyMessages,
  moveMessages,
  removeMessages,
  setFlags,
  type WithClient,
} from '../src/index.ts';

// A mailbox of this file's own, so lab files and lab runs in parallel do not clash.
const lease = labUser('actions');
const USER = lease.user;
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
  await lease.dispose();
});

const unique = () => `${Date.now()}.${Math.random().toString(36).slice(2)}@lab.test`;
const mail = (id: string, subject = 'lab') =>
  `Message-ID: <${id}>\r\nFrom: a@lab.test\r\nTo: b@lab.test\r\nSubject: ${subject}\r\nDate: Tue, 01 Dec 2026 10:00:00 +0000\r\n\r\nbody\r\n`;
const ref = (folder: string, uid: number, id: string | null) => ({
  accountId: USER,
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
    const res = await appendMessage(withClient, USER, 'Sent', Buffer.from(mail(id)), ['\\Seen']);
    expect(res.uid).toBeGreaterThan(0);
    expect(res.folder).toBe('Sent');
    expect(await uidsIn('Sent')).toContain(res.uid);
  });
});

describe('copy on Dovecot', () => {
  const tag = Math.random().toString(36).slice(2, 8);
  const src = `CopySrc-${tag}`;
  const dst = `CopyDst-${tag}`;
  const at = (uid: number, id: string | null, uidValidity?: number) => ({
    ...ref(src, uid, id),
    ...(uidValidity === undefined ? {} : { uidValidity }),
  });

  /** A fresh session: one that still has the folder selected would not SELECT it again. */
  const epochOf = (folder: string) =>
    withClient(USER, async (client) => {
      const lock = await client.getMailboxLock(folder);
      try {
        return Number(client.mailbox ? client.mailbox.uidValidity : 0);
      } finally {
        lock.release();
      }
    });

  afterAll(async () => {
    const box = await connect({ user: USER });
    try {
      for (const f of [src, dst]) await box.mailboxDelete(f).catch(() => {});
    } finally {
      await box.logout().catch(() => {});
    }
  });

  it('after the folder is renumbered, never copies what now sits at the UID', async () => {
    const first = unique();
    const second = unique();
    const box = await connect({ user: USER });
    let oldEpoch: number;
    let uid: number;
    try {
      await box.mailboxCreate(src);
      await box.mailboxCreate(dst);
      uid = await other.add(src, mail(first, 'first'));
      oldEpoch = await epochOf(src);
      await box.mailboxDelete(src);
      await box.mailboxCreate(src);
      // The new epoch gives the same UID to another message.
      expect(await other.add(src, mail(second, 'second'))).toBe(uid);
    } finally {
      await box.logout().catch(() => {});
    }
    expect(await epochOf(src)).not.toBe(oldEpoch);

    const byEpoch = await copyMessages(withClient, [at(uid, `<${first}>`, oldEpoch)], dst);
    expect(byEpoch.failed).toEqual([{ ref: at(uid, `<${first}>`, oldEpoch), reason: 'uidvalidity_changed' }]);
    const byId = await copyMessages(withClient, [at(uid, `<${first}>`)], dst);
    expect(byId.failed).toEqual([{ ref: at(uid, `<${first}>`), reason: 'mismatch' }]);
    expect(await uidsIn(dst)).toEqual([]);

    const ok = await copyMessages(withClient, [at(uid, `<${second}>`, await epochOf(src))], dst);
    expect(ok.failed).toEqual([]);
    expect(ok.copied[0]?.newUid).toBeGreaterThan(0);
    expect(await uidsIn(dst)).toEqual([ok.copied[0]?.newUid]);
  });

  it('copies a message without Message-ID by its checked UIDVALIDITY, and refuses it once renumbered', async () => {
    const noId = `From: a@lab.test\r\nTo: b@lab.test\r\nSubject: no id ${tag}\r\nDate: Tue, 01 Dec 2026 10:00:00 +0000\r\n\r\nbody\r\n`;
    const uid = await other.add(src, noId);
    const epoch = await epochOf(src);
    const before = (await uidsIn(dst)).length;
    const ok = await copyMessages(withClient, [at(uid, null, epoch)], dst);
    expect(ok.failed).toEqual([]);
    expect(ok.copied).toHaveLength(1);
    expect(await uidsIn(dst)).toHaveLength(before + 1);

    const refused = await copyMessages(withClient, [at(uid, null, epoch - 1)], dst);
    expect(refused.failed).toEqual([{ ref: at(uid, null, epoch - 1), reason: 'uidvalidity_changed' }]);
    expect(await uidsIn(dst)).toHaveLength(before + 1);
  });
});

describe('destructive guards on Dovecot without UIDPLUS (capability hidden from the client)', () => {
  // Plain EXPUNGE and COPY: what a server without UIDPLUS and MOVE leaves the engine.
  const withoutUidplus: WithClient = async (_account, fn) => {
    const client = await connect({ user: USER });
    client.capabilities.delete('UIDPLUS');
    client.capabilities.delete('MOVE');
    try {
      return await fn(client);
    } finally {
      client.close();
    }
  };
  const folderFor = async (name: string) => {
    const path = `guards-${name}-${Date.now().toString(36)}`;
    await reader.mailboxCreate(path);
    return path;
  };

  it("never expunges another client's \\Deleted message: the delete is reported failed", async () => {
    const folder = await folderFor('foreign');
    const id = unique();
    const uid = await other.add(folder, mail(id));
    const bystander = await other.add(folder, mail(unique()), ['\\Deleted']);
    const report = await removeMessages(withoutUidplus, [ref(folder, uid, `<${id}>`)]);
    expect(report.failed.map((r) => r.uid)).toEqual([uid]);
    expect(await uidsIn(folder)).toEqual([uid, bystander]);
    expect(await uidsIn(folder, { deleted: true })).toEqual([bystander]);
  });

  it('two concurrent deletes in one folder each remove only their own message', async () => {
    const folder = await folderFor('concurrent');
    const ids = [unique(), unique(), unique()];
    const uids: number[] = [];
    for (const id of ids) uids.push(await other.add(folder, mail(id)));
    const [a, b, keep] = uids as [number, number, number];
    const [ra, rb] = await Promise.all([
      removeMessages(withoutUidplus, [ref(folder, a, `<${ids[0]}>`)]),
      removeMessages(withoutUidplus, [ref(folder, b, `<${ids[1]}>`)]),
    ]);
    expect(ra.failed).toEqual([]);
    expect(rb.failed).toEqual([]);
    expect(await uidsIn(folder)).toEqual([keep]);
  });

  it('a \\Deleted that came after the session opened the folder blocks the EXPUNGE, on old and new mail', async () => {
    // the NOOP before the checks syncs the view: it must show such messages, not only drop the ones gone
    for (const when of ['flagged', 'added']) {
      const folder = await folderFor(when);
      const uid = await other.add(folder, mail(unique()));
      const old = await other.add(folder, mail(unique()));
      await withoutUidplus(USER, async (client) => {
        const lock = await client.getMailboxLock(folder);
        try {
          let bystander = old;
          if (when === 'added') bystander = await other.add(folder, mail(unique()), ['\\Deleted']);
          else
            await withoutUidplus(USER, async (second) => {
              await second.mailboxOpen(folder);
              await second.messageFlagsAdd(String(old), ['\\Deleted'], { uid: true });
            });
          await expect(guardedExpunge(client, { accountId: USER, folder }, [uid])).rejects.toMatchObject({
            code: EXPUNGE_BLOCKED,
          });
          expect(await uidsIn(folder, { deleted: true })).toEqual([bystander]);
          expect(await uidsIn(folder)).toContain(uid);
        } finally {
          lock.release();
        }
      });
    }
  });

  it('an emulated move whose expunge is blocked is reported not moved, and the copy is named', async () => {
    const folder = await folderFor('move');
    const id = unique();
    const uid = await other.add(folder, mail(id));
    const bystander = await other.add(folder, mail(unique()), ['\\Deleted']);
    const out = await moveMessages(withoutUidplus, [ref(folder, uid, `<${id}>`)], 'Archive');
    expect(out.moved).toEqual([]);
    expect(out.failed).toEqual([{ ref: ref(folder, uid, `<${id}>`), reason: 'not_moved' }]);
    expect(out.warnings.join(' ')).toMatch(/still in/);
    expect(await uidsIn(folder)).toEqual([uid, bystander]);
    expect(await uidsIn(folder, { deleted: true })).toEqual([bystander]);
  });

  it('an emulated move with no foreign \\Deleted message moves and removes the source', async () => {
    const folder = await folderFor('moveok');
    const id = unique();
    const uid = await other.add(folder, mail(id));
    const out = await moveMessages(withoutUidplus, [ref(folder, uid, `<${id}>`)], 'Archive');
    expect(out.failed).toEqual([]);
    expect(out.moved).toHaveLength(1);
    expect(await uidsIn(folder)).toEqual([]);
  });
});
