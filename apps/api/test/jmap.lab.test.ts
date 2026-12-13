// The JMAP engine against Stalwart (lab/compat/compose.yml), and the integrity check of docs/JMAP-PLAN.md §6:
// Stalwart serves IMAP and JMAP on the same store, so the rows the IMAP engine and the JMAP engine write for
// the same mailbox must name the same messages, folder by folder, with the same flags (UIDs differ: the JMAP
// ones are synthetic, so they are compared through the Message-ID, one UID per message). Changes made by
// another client (JMAP calls of the lab) must reach both. Every request of the JMAP engine is recorded: none
// may write. Needs PLIMAIL_LAB_JMAP_URL (Stalwart's HTTP), PLIMAIL_LAB_STALWART_IMAP (host:port of its IMAP)
// and the test database; runs with `pnpm --filter @plimail/api test:db`.
import { createLogger, encrypt } from '@plimail/core';
import { createMailEngine } from '@plimail/imap';
import { guardedTransport, JmapMailEngine, type JmapTransport } from '@plimail/jmap';
import {
  jmapLab,
  jmapLabCall,
  jmapLabEnabled,
  jmapLabMailbox,
  jmapLabUrl,
  resetJmapUser,
  seedJmap,
} from '@plimail/lab';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb, testDatabaseUrl } from '../src/testing/db.ts';
import { TEST_ENCRYPTION_KEY } from '../src/testing.ts';

const USER = 'j1';
const imapAt = process.env.PLIMAIL_LAB_STALWART_IMAP ?? '127.0.0.1:1343';
const enabled = jmapLabEnabled() && Boolean(testDatabaseUrl());
const log = createLogger({ logLevel: 'silent' });

const eml = (id: string, subject: string, extra: string[] = [], body = `Body of ${subject}`) =>
  [
    `Message-ID: <${id}@lab.test>`,
    'From: Alice <alice@lab.test>',
    `To: ${USER}@lab.test`,
    `Subject: ${subject}`,
    'Date: Sat, 12 Dec 2026 10:00:00 +0000',
    ...extra,
    ...(extra.some((l) => l.startsWith('Content-Type')) ? [] : ['Content-Type: text/plain; charset=utf-8']),
    '',
    body,
    '',
  ].join('\r\n');

const WITH_FILE = eml(
  'file',
  'With a file',
  ['MIME-Version: 1.0', 'Content-Type: multipart/mixed; boundary="b"'],
  [
    '--b',
    'Content-Type: text/html; charset=utf-8',
    '',
    '<p>Hello <b>file</b></p><script>alert(1)</script>',
    '--b',
    'Content-Type: application/pdf; name="doc.pdf"',
    'Content-Disposition: attachment; filename="doc.pdf"',
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from('%PDF-1.4 lab').toString('base64'),
    '--b--',
  ].join('\r\n'),
);

type Row = { folder: string; uid: number; message_id: string; flags: string[] };
const SYSTEM = new Set(['\\Seen', '\\Flagged', '\\Answered', '\\Draft']);
/** Flags both protocols must agree on: the system flags and user keywords (not the server's own `$...`). */
const shared = (flags: string[]) =>
  flags.filter((f) => SYSTEM.has(f) || !f.startsWith('$') || f.startsWith('$plimail')).sort();

describe.skipIf(!enabled)('JMAP engine against Stalwart, with the IMAP engine on the same store', () => {
  let t: TestDb;
  let jmap: JmapMailEngine;
  let imap: ReturnType<typeof createMailEngine>;
  let jmapAccount = '';
  let imapAccount = '';
  const posted: string[] = [];
  const urls: string[] = [];

  async function rowsOf(accountId: string): Promise<Row[]> {
    const { rows } = await t.pool.query(
      `SELECT folder, uid::int AS uid, message_id, flags FROM messages WHERE account_id = $1 ORDER BY folder, message_id`,
      [accountId],
    );
    return rows as Row[];
  }

  async function syncBoth(): Promise<void> {
    await jmap.syncNow(jmapAccount);
    await imap.syncFolders(imapAccount);
    const { rows } = await t.pool.query('SELECT path FROM folders WHERE account_id = $1', [imapAccount]);
    for (const r of rows as Array<{ path: string }>) await imap.syncFolder(imapAccount, r.path);
  }

  /** Folder -> Message-ID -> flags, for the folders that hold mail. */
  function view(rows: Row[]): Record<string, Record<string, string[]>> {
    const out: Record<string, Record<string, string[]>> = {};
    for (const r of rows) {
      out[r.folder] ??= {};
      (out[r.folder] as Record<string, string[]>)[r.message_id] = shared(r.flags);
    }
    return out;
  }

  async function expectSameMail(): Promise<void> {
    const viaJmap = await rowsOf(jmapAccount);
    const viaImap = await rowsOf(imapAccount);
    expect(view(viaJmap)).toEqual(view(viaImap));
    // one synthetic UID per Email, whatever the folder; distinct Emails never share one
    const uidOf = new Map<string, number>();
    for (const r of viaJmap) {
      const seen = uidOf.get(r.message_id);
      if (seen !== undefined) expect(r.uid, r.message_id).toBe(seen);
      uidOf.set(r.message_id, r.uid);
    }
    expect(new Set(uidOf.values()).size).toBe(uidOf.size);
  }

  beforeAll(async () => {
    await resetJmapUser(USER);
    const projects = await jmapLabMailbox(USER, 'Projects');
    const ids = await seedJmap(USER, [
      { raw: eml('one', 'One'), keywords: ['$seen'] },
      { raw: eml('two', 'Two'), keywords: ['$flagged'] },
      { raw: eml('three', 'Café =?ISO-8859-1?Q?caf=E9?=') },
      { raw: WITH_FILE },
      { raw: eml('four', 'Four'), mailbox: 'Projects' },
    ]);
    // one Email in two mailboxes: two rows, one UID
    await jmapLabCall(USER, (accountId) => [
      ['Email/set', { accountId, update: { [ids[1] as string]: { [`mailboxIds/${projects}`]: true } } }, 'u'],
    ]);

    t = await createTestDb();
    const { rows: u } = await t.pool.query(
      `INSERT INTO users (username, password_hash) VALUES ('jmap-lab-' || gen_random_uuid(), 'x') RETURNING id`,
    );
    const pass = encrypt(jmapLab.password, TEST_ENCRYPTION_KEY);
    const { rows: a } = await t.pool.query(
      `INSERT INTO email_accounts (user_id, name, email_address, protocol, auth_user, auth_pass)
       VALUES ($1, 'jmap', $2, 'jmap', $3, $4) RETURNING id`,
      [u[0].id, `${USER}@lab.test`, USER, pass],
    );
    jmapAccount = a[0].id;
    await t.pool.query('INSERT INTO jmap_accounts (account_id, session_url) VALUES ($1, $2)', [
      jmapAccount,
      `${jmapLab.origin}/jmap/session`,
    ]);
    const [host, port] = imapAt.split(':');
    const { rows: b } = await t.pool.query(
      `INSERT INTO email_accounts (user_id, name, email_address, imap_host, imap_port, imap_tls, auth_user, auth_pass)
       VALUES ($1, 'imap', $2, $3, $4, false, $5, $6) RETURNING id`,
      [u[0].id, `${USER}@lab.test`, host, Number(port), USER, pass],
    );
    imapAccount = b[0].id;

    // Through the guarded transport, as in production; the lab is plain HTTP on 127.0.0.1.
    const guarded = guardedTransport({ policy: { allowInsecureTls: true, allowPrivateHosts: true } });
    const transport: JmapTransport = (req) => {
      urls.push(`${req.method} ${req.url.pathname}`);
      if (req.body) {
        try {
          const calls = (JSON.parse(new TextDecoder().decode(req.body)) as { methodCalls?: unknown[][] })
            .methodCalls;
          for (const c of calls ?? []) posted.push(String(c[0]));
        } catch {
          posted.push('(not JSON)');
        }
      }
      return guarded({ ...req, url: jmapLabUrl(req.url) });
    };
    jmap = new JmapMailEngine({ db: t.db, log, encryptionKey: TEST_ENCRYPTION_KEY, transport, pollMs: 1e9 });
    imap = createMailEngine({
      db: t.db,
      config: { encryptionKey: TEST_ENCRYPTION_KEY },
      log,
      policy: { allowInsecureTls: true, allowPrivateHosts: true },
      timings: { poolSize: 2 },
      backfill: { batchSize: 500, batchDelayMs: 0, errorDelayMs: 0, batchesPerConn: 50 },
    });
    await jmap.start(jmapAccount);
    await imap.start(imapAccount);
  }, 120_000);

  afterAll(async () => {
    await jmap?.shutdown();
    await imap?.shutdown().catch(() => {});
    await resetJmapUser(USER).catch(() => {});
    await t?.close();
  });

  it('syncs the same messages, folders and flags as the IMAP engine', async () => {
    await syncBoth();
    expect(jmap.health(jmapAccount)).toMatchObject({ state: 'idle', connected: true, problem: null });
    const rows = await rowsOf(jmapAccount);
    expect(rows.filter((r) => r.message_id === '<two@lab.test>').map((r) => r.folder)).toEqual([
      'INBOX',
      'Projects',
    ]);
    expect(rows.find((r) => r.message_id === '<one@lab.test>')?.flags).toContain('\\Seen');
    expect(rows.some((r) => r.flags.some((f) => f.startsWith('$has')))).toBe(false);
    await expectSameMail();
  }, 120_000);

  it('follows what another client changes, as IMAP sees it', async () => {
    const [query] = await jmapLabCall(USER, (accountId) => [['Email/query', { accountId }, 'q']]);
    const got = await jmapLabCall(USER, (accountId) => [
      ['Email/get', { accountId, ids: query?.ids, properties: ['messageId'] }, 'g'],
    ]);
    const byMid = new Map(
      ((got[0]?.list ?? []) as Array<{ id: string; messageId: string[] }>).map((e) => [e.messageId[0], e.id]),
    );
    const trash = await jmapLabMailbox(USER, 'trash');
    await jmapLabCall(USER, (accountId) => [
      [
        'Email/set',
        {
          accountId,
          update: {
            [byMid.get('three@lab.test') as string]: { 'keywords/$flagged': true, 'keywords/$seen': true },
            [byMid.get('four@lab.test') as string]: { mailboxIds: { [trash]: true } },
          },
          destroy: [byMid.get('one@lab.test')],
        },
        's',
      ],
    ]);
    await seedJmap(USER, [{ raw: eml('five', 'Five') }]);
    await syncBoth();
    const rows = await rowsOf(jmapAccount);
    expect(rows.some((r) => r.message_id === '<one@lab.test>')).toBe(false);
    expect(rows.find((r) => r.message_id === '<four@lab.test>')?.folder).toMatch(/Deleted|Trash/i);
    expect(rows.find((r) => r.message_id === '<three@lab.test>')?.flags).toEqual(
      expect.arrayContaining(['\\Flagged', '\\Seen']),
    );
    await expectSameMail();
  }, 120_000);

  it('reads a body and its attachment from the blob as the IMAP engine reads them over IMAP', async () => {
    const pick = async (accountId: string) => {
      const r = (await rowsOf(accountId)).find((x) => x.message_id === '<file@lab.test>') as Row;
      const { rows } = await t.pool.query(
        'SELECT uid_validity::text AS v FROM folders WHERE account_id = $1 AND path = $2',
        [accountId, r.folder],
      );
      return {
        accountId,
        folder: r.folder,
        uid: r.uid,
        uidValidity: Number(rows[0].v),
        messageId: r.message_id,
      };
    };
    const viaJmap = await jmap.fetchBody(await pick(jmapAccount));
    const viaImap = await imap.fetchBody(await pick(imapAccount));
    expect(viaJmap.html).toContain('Hello <b>file</b>');
    expect(viaJmap.html).not.toContain('script');
    expect(viaJmap.html).toBe(viaImap.html);
    expect(viaJmap.attachments).toEqual(viaImap.attachments);
    const [part] = await jmap.fetchParts(await pick(jmapAccount), [viaJmap.attachments[0]?.partId as string]);
    expect(Buffer.from(part?.data ?? []).toString()).toBe('%PDF-1.4 lab');
  }, 60_000);

  it('sent nothing that writes: only reads and blob downloads', async () => {
    expect(posted.length).toBeGreaterThan(0);
    expect(posted.filter((m) => !/\/(get|changes|query)$/.test(m))).toEqual([]);
    expect(urls.filter((u) => u.startsWith('POST') && !u.includes('/jmap/'))).toEqual([]);
    expect(urls.some((u) => /upload/.test(u))).toBe(false);
  });
});
