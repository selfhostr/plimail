import { writeFile } from 'node:fs/promises';
import type { EngineEvent, MessageRef } from '@plimail/contract';
import { createDb, encrypt } from '@plimail/core';
import { loadFixtures } from '@plimail/lab';
import type { ImapFlow, ListResponse } from 'imapflow';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createMailEngine, type ImapMailEngine, loadFolderRoles } from '../../src/index.ts';
import { compatServer, rawClient } from './server.ts';

// The engine against one IMAP server named by PLIMAIL_COMPAT_* (COMPAT.md): every step a user depends on,
// with the path the server's capabilities lead to. The mailbox is a throwaway lab user's: the suite empties
// it first. The database is the run's disposable PostgreSQL (labSetup.ts).
const server = compatServer();
const KEY = '0123456789abcdef'.repeat(4);
const url = process.env.PLIMAIL_TEST_DATABASE_URL;
const silent = {
  debug() {},
  info() {},
  warn() {},
  error() {},
  fatal() {},
  trace() {},
  child: () => silent,
} as never;

const ROLES = [
  ['archive', '\\Archive', 'Archive'],
  ['trash', '\\Trash', 'Trash'],
  ['drafts', '\\Drafts', 'Drafts'],
  ['sent', '\\Sent', 'Sent'],
  ['spam', '\\Junk', 'Junk'],
] as const;
type Role = (typeof ROLES)[number][0];

const unique = () => `${Date.now()}.${Math.random().toString(36).slice(2)}@compat.test`;
const mail = (id: string, subject: string) =>
  [
    `Message-ID: <${id}>`,
    'From: Other <other@compat.test>',
    `To: ${server.email}`,
    `Subject: ${subject}`,
    'Date: Tue, 01 Dec 2026 10:00:00 +0000',
    'MIME-Version: 1.0',
    'Content-Type: text/html; charset=utf-8',
    '',
    `<p onclick="steal()">Hello ${subject}</p><script>alert(1)</script>`,
    '',
  ].join('\r\n');

async function until<T>(
  get: () => Promise<T | undefined | null | false> | T | undefined | null | false,
  ms: number,
  what: string,
): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const v = await get();
    if (v) return v;
    if (Date.now() > deadline) throw new Error(`timed out after ${ms} ms waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

/** What the run found and which path each step took; written to PLIMAIL_COMPAT_REPORT when set. */
const report: {
  server: string;
  capabilities: string[];
  enabled: string[];
  delimiter: string | null;
  rolesFromServer: Partial<Record<Role, string>>;
  rolesCreated: Role[];
  rejectedFixtures: string[];
  notes: string[];
} = {
  server: server.name,
  capabilities: [],
  enabled: [],
  delimiter: null,
  rolesFromServer: {},
  rolesCreated: [],
  rejectedFixtures: [],
  notes: [],
};

describe.skipIf(!url)(`MailEngine on ${server.name}`, () => {
  const { db, pool } = createDb({ databaseUrl: url ?? 'postgres://x' }, silent);
  const events: EngineEvent[] = [];
  const roleFolder = {} as Record<Role, string>;
  let raw: ImapFlow;
  let engine: ImapMailEngine;
  let accountId = '';
  const has = (cap: string) => report.capabilities.includes(cap);

  /**
   * The server's truth, from a fresh SELECT as the engine's sync does: a NOOP is not enough everywhere
   * (Stalwart never tells a session of the expunge of a message that session APPENDed, COMPAT.md).
   */
  async function serverState(path: string, { reselect = true } = {}) {
    const lock = await raw.getMailboxLock(path);
    try {
      if (reselect) await raw.mailboxOpen(path);
      else await raw.noop();
      const all = await raw.search({ all: true }, { uid: true });
      const unseen = await raw.search({ seen: false }, { uid: true });
      const flagged = await raw.search({ flagged: true }, { uid: true });
      const mb = raw.mailbox;
      if (!mb || !Array.isArray(all) || !Array.isArray(unseen) || !Array.isArray(flagged))
        throw new Error('read');
      const sorted = (xs: number[]) => [...xs].sort((a, b) => a - b);
      return {
        uids: sorted(all),
        unseen: sorted(unseen),
        flagged: sorted(flagged),
        uidValidity: Number(mb.uidValidity),
      };
    } finally {
      lock.release();
    }
  }

  async function messageIdAt(path: string, uid: number): Promise<string | null> {
    const lock = await raw.getMailboxLock(path);
    try {
      const msg = await raw.fetchOne(String(uid), { envelope: true }, { uid: true });
      return msg ? (msg.envelope?.messageId ?? null) : null;
    } finally {
      lock.release();
    }
  }

  async function add(path: string, source: string | Buffer, flags: string[] = []): Promise<number> {
    const res = await raw.append(path, source, flags);
    if (!res) throw new Error(`APPEND to ${path} refused`);
    if (res.uid) return res.uid;
    // no APPENDUID (no UIDPLUS): the newest UID is ours, nothing else writes to this mailbox now
    const { uids } = await serverState(path);
    return uids[uids.length - 1] as number;
  }

  async function cacheState(path: string) {
    const rows = await db
      .selectFrom('messages')
      .select(['uid', 'is_read', 'is_starred'])
      .where('account_id', '=', accountId)
      .where('folder', '=', path)
      .execute();
    const sorted = (xs: number[]) => xs.sort((a, b) => a - b);
    return {
      uids: sorted(rows.map((r) => Number(r.uid))),
      unseen: sorted(rows.filter((r) => r.is_read === false).map((r) => Number(r.uid))),
      flagged: sorted(rows.filter((r) => r.is_starred === true).map((r) => Number(r.uid))),
    };
  }

  async function expectConverged(path: string) {
    const s = await serverState(path);
    const c = await cacheState(path);
    expect(c.uids).toEqual(s.uids);
    expect(c.unseen).toEqual(s.unseen);
    expect(c.flagged).toEqual(s.flagged);
    return s;
  }

  async function refOf(messageId: string, folder = 'INBOX'): Promise<MessageRef> {
    const row = await db
      .selectFrom('messages as m')
      .innerJoin('folders as f', (j) =>
        j.onRef('f.account_id', '=', 'm.account_id').onRef('f.path', '=', 'm.folder'),
      )
      .select(['m.uid', 'm.message_id', 'f.uid_validity'])
      .where('m.account_id', '=', accountId)
      .where('m.folder', '=', folder)
      .where('m.message_id', '=', `<${messageId}>`)
      .executeTakeFirstOrThrow();
    return {
      accountId,
      folder,
      uid: Number(row.uid),
      uidValidity: Number(row.uid_validity),
      messageId: row.message_id,
    };
  }

  async function emptyMailbox(path: string) {
    const lock = await raw.getMailboxLock(path);
    try {
      if (raw.mailbox && raw.mailbox.exists > 0) await raw.messageDelete('1:*', { uid: false });
    } finally {
      lock.release();
    }
  }

  beforeAll(async () => {
    raw = await rawClient(server);
    report.capabilities = [...raw.capabilities.keys()].map((c) => c.toUpperCase()).sort();
    report.enabled = [...raw.enabled].sort();

    // A clean mailbox: leftovers of an earlier run would only make the comparisons noisier.
    const list: ListResponse[] = await raw.list();
    report.delimiter = list.find((f) => f.path === 'INBOX')?.delimiter ?? list[0]?.delimiter ?? null;
    for (const f of list
      .filter((f) => f.name.startsWith('cx-'))
      .sort((a, b) => b.path.length - a.path.length))
      await raw.mailboxDelete(f.path).catch(() => {});
    for (const [role, use, name] of ROLES) {
      const found = list.find((f) => f.specialUse === use);
      if (found) {
        roleFolder[role] = found.path;
        report.rolesFromServer[role] = found.path;
      } else {
        const made = await raw.mailboxCreate(name);
        roleFolder[role] = made.path;
        report.rolesCreated.push(role);
      }
    }
    for (const path of ['INBOX', ...Object.values(roleFolder)]) await emptyMailbox(path);

    for (const { name, raw: eml } of await loadFixtures()) {
      if (name === 'invitation.eml') continue;
      try {
        await add('INBOX', eml);
      } catch (err) {
        report.rejectedFixtures.push(`${name}: ${String((err as Error).message ?? err)}`);
      }
    }
    for (let i = 0; i < 5; i++) await add('INBOX', mail(unique(), `seed ${i}`), i % 2 ? ['\\Seen'] : []);

    const u = await pool.query(
      `INSERT INTO users (username, password_hash) VALUES ('compat-' || gen_random_uuid(), 'x') RETURNING id`,
    );
    const a = await pool.query(
      `INSERT INTO email_accounts (user_id, name, email_address, imap_host, imap_port, imap_tls, imap_skip_tls_verify, auth_user, auth_pass)
       VALUES ($1, $2, $3, $4, $5, $6, true, $7, $8) RETURNING id`,
      [
        u.rows[0].id,
        server.name,
        server.email,
        server.host,
        server.port,
        server.tls,
        server.user,
        encrypt(server.password, KEY),
      ],
    );
    accountId = a.rows[0].id;
    engine = createMailEngine({
      db,
      config: { encryptionKey: KEY },
      log: silent,
      policy: { allowInsecureTls: true, allowPrivateHosts: true },
      backfill: { batchSize: 200, batchDelayMs: 0, errorDelayMs: 0, batchesPerConn: 50 },
    });
    engine.on('new_messages', (e) => events.push(e));
    engine.on('account_error', (e) => events.push(e));
  }, 180_000);

  afterAll(async () => {
    await engine?.shutdown();
    if (process.env.PLIMAIL_COMPAT_REPORT)
      await writeFile(process.env.PLIMAIL_COMPAT_REPORT, `${JSON.stringify(report, null, 2)}\n`);
    console.info(`compat ${server.name}: ${JSON.stringify(report)}`);
    await raw?.logout().catch(() => {});
    await pool.end();
  });

  // Dovecot and GreenMail close a session whose selected mailbox another session renamed or deleted
  beforeEach(async () => {
    if (raw && !raw.usable) raw = await rawClient(server);
  });

  it('connects, lists the folders and finds each role', async () => {
    await engine.start(accountId);
    expect(engine.health(accountId)).toMatchObject({ connected: true, lastError: null });
    await engine.syncFolders(accountId);
    const roles = await loadFolderRoles(db, accountId);
    for (const [role] of ROLES) expect({ role, path: roles[role] }).toEqual({ role, path: roleFolder[role] });
  }, 120_000);

  it('syncs INBOX to the server state and decodes the headers', async () => {
    await engine.syncFolder(accountId, 'INBOX');
    await expectConverged('INBOX');
    const rows = await db
      .selectFrom('messages')
      .select(['uid', 'message_id', 'subject', 'from_name'])
      .where('account_id', '=', accountId)
      .where('folder', '=', 'INBOX')
      .execute();
    const byId = new Map(rows.map((r) => [r.message_id, r]));
    if (!report.rejectedFixtures.some((r) => r.startsWith('encoded-words')))
      expect(byId.get('<encoded-words@lab.test>')).toMatchObject({
        subject: 'Été 2025 ✓ 日本語 et café',
        from_name: 'François Müller',
      });
    // Raw 8-bit bytes in a header: decoded when the server kept them, noted when the server rewrote them.
    const raw8 = byId.get('<raw8bit-header@lab.test>');
    if (raw8) {
      const lock = await raw.getMailboxLock('INBOX');
      let header: Buffer = Buffer.alloc(0);
      try {
        const msg = await raw.fetchOne(String(raw8.uid), { headers: ['subject'] }, { uid: true });
        header = msg ? (msg.headers ?? header) : header;
      } finally {
        lock.release();
      }
      if (header.includes(Buffer.from('Café résumé', 'latin1')))
        expect(raw8.subject).toBe('Café résumé (raw 8-bit subject)');
      else
        report.notes.push(
          `raw 8-bit Subject rewritten by the server: ${JSON.stringify(header.toString('latin1').trim())}`,
        );
    }
  }, 120_000);

  it('gets new mail pushed over IDLE, or by the next sync without it', async () => {
    const id = unique();
    if (has('IDLE')) {
      await until(() => engine.health(accountId).idling, 15_000, 'IDLE');
      await add('INBOX', mail(id, `push ${id}`));
      const arrived = await until(
        () =>
          events.find((e) => e.type === 'new_messages' && e.messages.some((m) => m.subject === `push ${id}`)),
        // Cyrus's test image says nothing over IDLE for a minute: the engine's own probe of INBOX finds the mail, in
        // about 10 s.
        30_000,
        'new_messages over IDLE',
      );
      expect(arrived).toMatchObject({ accountId, folder: 'INBOX', count: 1 });
    } else {
      // no IDLE: nothing to expect from the push, and no health warning for its absence
      expect(engine.health(accountId).idling).toBe(false);
      await add('INBOX', mail(id, `poll ${id}`));
      await engine.syncFolder(accountId, 'INBOX');
      await refOf(id);
      expect(engine.health(accountId).problem).toBeNull();
    }
  }, 60_000);

  it('fetches a sanitized body', async () => {
    const id = unique();
    await add('INBOX', mail(id, `body ${id}`));
    await engine.syncFolder(accountId, 'INBOX');
    const body = await engine.fetchBody(await refOf(id));
    expect(body.html).toContain(`Hello body ${id}`);
    expect(body.html).not.toMatch(/<script|onclick/i);
  }, 60_000);

  it('reads a nested multipart through the server BODYSTRUCTURE, and an attachment by its part', async (ctx) => {
    const id = unique();
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64',
    );
    const pdf = Buffer.from(Array.from({ length: 3000 }, (_, i) => (i * 7) % 256));
    const b64 = (b: Buffer) => b.toString('base64').replace(/.{76}/g, '$&\r\n');
    const source = [
      `Message-ID: <${id}>`,
      'From: Other <other@compat.test>',
      `To: ${server.email}`,
      'Subject: nested',
      'Date: Tue, 01 Dec 2026 10:00:00 +0000',
      'MIME-Version: 1.0',
      'Content-Type: multipart/mixed; boundary="MIX"',
      '',
      '--MIX',
      'Content-Type: multipart/related; boundary="REL"',
      '',
      '--REL',
      'Content-Type: multipart/alternative; boundary="ALT"',
      '',
      '--ALT',
      'Content-Type: text/plain; charset=utf-8',
      '',
      'Hello plain',
      '--ALT',
      'Content-Type: text/html; charset=utf-8',
      '',
      '<p>Hello <img src="cid:logo@compat"></p><script>x()</script>',
      '--ALT--',
      '--REL',
      'Content-Type: image/png; name="logo.png"',
      'Content-ID: <logo@compat>',
      'Content-Disposition: inline',
      'Content-Transfer-Encoding: base64',
      '',
      b64(png),
      '--REL--',
      '--MIX',
      'Content-Type: application/pdf; name="doc.pdf"',
      'Content-Disposition: attachment; filename="doc.pdf"',
      'Content-Transfer-Encoding: base64',
      '',
      b64(pdf),
      '--MIX--',
      '',
    ].join('\r\n');
    const uid = await add('INBOX', source);
    // Parts are decoded by the Content-Transfer-Encoding of BODY[part.MIME]: a server that answers it
    // with another part's header hands out undecoded bytes, whoever the client is.
    const lock = await raw.getMailboxLock('INBOX');
    let mime = '';
    try {
      const msg = await raw.fetchOne(String(uid), { bodyParts: ['1.2.mime'] }, { uid: true });
      mime = msg ? (msg.bodyParts?.get('1.2.mime')?.toString('latin1') ?? '') : '';
    } finally {
      lock.release();
    }
    if (!/^content-type:\s*image\/png/im.test(mime)) {
      report.notes.push(
        `BODY[1.2.MIME] of a nested part answered with another header: ${JSON.stringify(mime)}`,
      );
      ctx.skip('the server answers BODY[1.2.MIME] with another part header');
    }
    await engine.syncFolder(accountId, 'INBOX');
    const ref = await refOf(id);
    const body = await engine.fetchBody(ref);
    expect(body.html).toContain(`src="data:image/png;base64,${png.toString('base64')}"`);
    expect(body.html).not.toMatch(/cid:|<script/);
    expect(body.attachments).toMatchObject([
      { partId: '2', filename: 'doc.pdf', contentType: 'application/pdf' },
    ]);
    const [part] = await engine.fetchParts(ref, ['2']);
    expect(part).toMatchObject({ partId: '2', contentType: 'application/pdf', filename: 'doc.pdf' });
    expect(Buffer.from(part?.data ?? []).equals(pdf)).toBe(true);
  }, 60_000);

  it('decodes an 8-bit ISO-8859-1 body by its declared charset', async () => {
    const id = unique();
    const source = Buffer.concat([
      Buffer.from(
        [
          `Message-ID: <${id}>`,
          'From: Other <other@compat.test>',
          `To: ${server.email}`,
          'Subject: latin1 body',
          'MIME-Version: 1.0',
          'Content-Type: text/plain; charset=ISO-8859-1',
          'Content-Transfer-Encoding: 8bit',
          '',
          '',
        ].join('\r\n'),
      ),
      Buffer.from('Voilà un été très chaud: café, naïve\r\n', 'latin1'),
    ]);
    await add('INBOX', source);
    await engine.syncFolder(accountId, 'INBOX');
    const body = await engine.fetchBody(await refOf(id));
    expect(body.text?.trim()).toBe('Voilà un été très chaud: café, naïve');
  }, 60_000);

  it('finds a message by its Message-ID and a draft by the message it answers', async (ctx) => {
    const id = unique();
    const uid = await add('INBOX', mail(id, 'find me'));
    // RFC 9051 6.4.4: HEADER with a field name matches on the field's text, an empty string on its presence
    const lock = await raw.getMailboxLock('INBOX');
    let hits: number[] | false | undefined = false;
    try {
      hits = await raw.search({ header: { 'message-id': '' } }, { uid: true });
    } finally {
      lock.release();
    }
    if (!Array.isArray(hits) || !hits.includes(uid)) {
      report.notes.push('SEARCH HEADER MESSAGE-ID "" does not match a message that has the header');
      ctx.skip('the server does not search the Message-ID header');
    }
    expect(await engine.findUidByMessageId(accountId, 'INBOX', `<${id}>`)).toBe(uid);
    expect(await engine.findUidByMessageId(accountId, 'INBOX', `<${unique()}>`)).toBeNull();

    const draftId = unique();
    const draft = mail(draftId, 'Re: find me').replace(
      'MIME-Version',
      `In-Reply-To: <${id}>\r\nReferences: <${id}>\r\nMIME-Version`,
    );
    const draftUid = await add(roleFolder.drafts, draft, ['\\Draft', '\\Seen']);
    const found = await engine.findDrafts(accountId, roleFolder.drafts, { inReplyTo: [`<${id}>`] });
    expect(found.map((r) => r.uid)).toEqual([draftUid]);
    expect(await engine.removeDraft(accountId, roleFolder.drafts, draftUid)).toBe('removed');
  }, 60_000);

  it('backfills a folder larger than one batch', async () => {
    const path = (await raw.mailboxCreate(`cx-bulk-${Date.now().toString(36)}`)).path;
    const count = 450;
    for (let i = 0; i < count; i++) await add(path, mail(unique(), `bulk ${i}`), i % 3 ? ['\\Seen'] : []);
    await engine.syncFolders(accountId);
    await engine.syncFolder(accountId, path);
    const s = await expectConverged(path);
    expect(s.uids).toHaveLength(count);
    await raw.mailboxDelete(path);
  }, 180_000);

  it('pushes its own flag changes and picks up those made elsewhere', async () => {
    const mine = unique();
    const theirs = unique();
    const mineUid = await add('INBOX', mail(mine, 'flag mine'));
    const theirsUid = await add('INBOX', mail(theirs, 'flag theirs'), ['\\Seen']);
    await engine.syncFolder(accountId, 'INBOX');
    const ref = await refOf(mine);

    await engine.setFlags([ref], ['\\Seen', '\\Flagged'], 'add');
    let s = await serverState('INBOX');
    expect(s.unseen).not.toContain(mineUid);
    expect(s.flagged).toContain(mineUid);
    await engine.setFlags([ref], ['\\Flagged'], 'remove');
    s = await serverState('INBOX');
    expect(s.flagged).not.toContain(mineUid);

    // another client: unread, flagged
    const lock = await raw.getMailboxLock('INBOX');
    try {
      await raw.messageFlagsRemove(String(theirsUid), ['\\Seen'], { uid: true });
      await raw.messageFlagsAdd(String(theirsUid), ['\\Flagged'], { uid: true });
    } finally {
      lock.release();
    }
    await engine.syncFolder(accountId, 'INBOX');
    await expectConverged('INBOX');
  }, 60_000);

  it('drops the row of a message expunged elsewhere', async () => {
    const id = unique();
    const uid = await add('INBOX', mail(id, 'expunged elsewhere'));
    await engine.syncFolder(accountId, 'INBOX');
    await refOf(id);
    const lock = await raw.getMailboxLock('INBOX');
    try {
      await raw.messageDelete(String(uid), { uid: true });
    } finally {
      lock.release();
    }
    await engine.syncFolder(accountId, 'INBOX');
    await expectConverged('INBOX');
  }, 60_000);

  it('moves to Archive and names the new UID', async () => {
    const id = unique();
    await add('INBOX', mail(id, 'to archive'));
    await engine.syncFolder(accountId, 'INBOX');
    const ref = await refOf(id);
    const moved = await engine.move([ref], roleFolder.archive);
    expect(moved.failed).toEqual([]);
    const newUid = moved.moved[0]?.newUid;
    expect(newUid).toBeTypeOf('number');
    // the session that APPENDed the message, still on INBOX: does a NOOP tell it the message left?
    if ((await serverState('INBOX', { reselect: false })).uids.includes(ref.uid))
      report.notes.push('a session that APPENDed a message is never told of its expunge by another session');
    expect((await serverState('INBOX')).uids).not.toContain(ref.uid);
    expect(await messageIdAt(roleFolder.archive, newUid as number)).toBe(`<${id}>`);
    // the engine's own sessions are not misled: its sync SELECTs again
    await engine.syncFolder(accountId, 'INBOX');
    await expectConverged('INBOX');
  }, 60_000);

  it('removes only the message it was told about, and leaves other \\Deleted mail alone', async () => {
    const id = unique();
    const bystander = unique();
    const uid = await add('INBOX', mail(id, 'to remove'));
    // another client's message marked \Deleted and not expunged yet: a plain EXPUNGE would take it too
    const bystanderUid = await add('INBOX', mail(bystander, 'deleted elsewhere'), ['\\Deleted']);
    await engine.syncFolder(accountId, 'INBOX');
    const ref = await refOf(id);

    const wrong = { ...ref, messageId: `<${unique()}>` };
    expect(await engine.remove([wrong])).toEqual([{ ref: wrong, outcome: 'mismatch' }]);
    const renumbered = { ...ref, uidValidity: (ref.uidValidity ?? 0) + 1 };
    expect(await engine.remove([renumbered])).toEqual([{ ref: renumbered, outcome: 'uidvalidity_changed' }]);
    expect((await serverState('INBOX')).uids).toContain(uid);

    if (!has('UIDPLUS')) {
      // a plain EXPUNGE would take the bystander: nothing is expunged while it carries \Deleted
      expect(await engine.remove([ref])).toEqual([{ ref, outcome: 'failed' }]);
      const blocked = await serverState('INBOX');
      expect(blocked.uids).toContain(uid);
      expect(blocked.uids).toContain(bystanderUid);
      report.notes.push(
        'no UIDPLUS: permanent delete waits until no other \\Deleted message is in the folder',
      );
      return;
    }
    expect(await engine.remove([ref])).toEqual([{ ref, outcome: 'removed' }]);
    expect(await engine.remove([ref])).toEqual([{ ref, outcome: 'gone' }]);
    const after = await serverState('INBOX');
    expect(after.uids).not.toContain(uid);
    expect(after.uids).toContain(bystanderUid);
    expect(await messageIdAt('INBOX', bystanderUid)).toBe(`<${bystander}>`);
  }, 60_000);

  it('appends a draft, then removes exactly that draft', async () => {
    const id = unique();
    const uid = await engine.append(accountId, roleFolder.drafts, Buffer.from(mail(id, 'draft')), [
      '\\Draft',
      '\\Seen',
    ]);
    if (!has('UIDPLUS')) report.notes.push(`APPEND without UIDPLUS answered uid ${uid}`);
    expect(uid).toBeTypeOf('number');
    expect(await messageIdAt(roleFolder.drafts, uid as number)).toBe(`<${id}>`);
    expect(await engine.removeDraft(accountId, roleFolder.drafts, uid as number)).toBe('removed');
    expect((await serverState(roleFolder.drafts)).uids).not.toContain(uid);
  }, 60_000);

  it('copies to another folder and keeps the original', async () => {
    const id = unique();
    const uid = await add('INBOX', mail(id, 'to copy'));
    await engine.syncFolder(accountId, 'INBOX');
    const ref = await refOf(id);
    const [copied] = await engine.copy([ref], roleFolder.archive);
    expect((await serverState('INBOX')).uids).toContain(uid);
    if (copied?.newUid != null) expect(await messageIdAt(roleFolder.archive, copied.newUid)).toBe(`<${id}>`);
    else report.notes.push('COPY did not name the new UID');
  }, 60_000);

  it('creates, fills, renames and deletes a folder with a non-ASCII name', async () => {
    const name = `cx-${Date.now().toString(36)}-Été 日本`;
    const path = await engine.createFolder(accountId, name);
    expect((await raw.list()).map((f) => f.path)).toContain(path);
    const id = unique();
    await add(path, mail(id, 'in a non-ASCII folder'));
    await engine.syncFolders(accountId);
    await engine.syncFolder(accountId, path);
    await refOf(id, path);
    await expectConverged(path);
    // this session off the folder: Dovecot closes a session whose selected mailbox is renamed under it
    await raw.mailboxOpen('INBOX');

    const renamed = `${name}-renamed`;
    await engine.renameFolder(accountId, path, renamed);
    let paths = (await raw.list()).map((f) => f.path);
    expect(paths).not.toContain(path);
    const renamedPath = paths.find((p) => p.endsWith(renamed));
    expect(renamedPath).toBeDefined();
    await engine.deleteFolder(accountId, renamedPath as string);
    paths = (await raw.list()).map((f) => f.path);
    expect(paths.some((p) => p.includes(name))).toBe(false);
  }, 60_000);

  it('marks the whole INBOX read', async () => {
    await add('INBOX', mail(unique(), 'unread one'));
    await engine.syncFolder(accountId, 'INBOX');
    // the caller marks its rows read first, as the API does (a sync in between must not undo them):
    // rows still unread in the cache are the user's to keep
    await db
      .updateTable('messages')
      .set({ is_read: true, read_changed_at: new Date() })
      .where('account_id', '=', accountId)
      .where('folder', '=', 'INBOX')
      .execute();
    const res = await engine.markAllRead(accountId, 'INBOX');
    expect(res.marked).toBeGreaterThan(0);
    expect((await serverState('INBOX')).unseen).toEqual([]);
  }, 60_000);

  it('raised no account error and reports a healthy account', async () => {
    expect(events.filter((e) => e.type === 'account_error')).toEqual([]);
    expect(engine.health(accountId)).toMatchObject({ connected: true, lastError: null, problem: null });
  });
});
