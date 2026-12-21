import { createDb } from '@plimail/core';
import { CIDS_SETTLED, PGP_ENCRYPTED_SNIPPET } from '@plimail/mime';
import type { ImapFlow } from 'imapflow';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { fakeBodyClient } from './fakeBodyClient.testkit.ts';
import { bodyIndexCandidates } from './indexer.ts';
import { missingBodies, prefetchRecentBodies } from './prefetch.ts';
import { type BodyRef, BodyUidValidityError, createBodyService } from './service.ts';
import type { StructNode } from './structure.ts';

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

const HTML = '<p>Hello <b>world</b></p><script>alert(1)</script>';
const htmlStructure: StructNode = {
  part: '1',
  type: 'text/html',
  parameters: { charset: 'utf-8' },
  size: HTML.length,
};

describe.skipIf(!url)('body service (postgres)', () => {
  const { db, pool } = createDb({ databaseUrl: url ?? 'postgres://x' }, silent);
  let accountId = '';
  let n = 100;

  const insert = async (extra: Record<string, unknown> = {}): Promise<BodyRef> => {
    const cols = Object.keys(extra)
      .map((k) => `, ${k}`)
      .join('');
    const params = Object.keys(extra)
      .map((_, i) => `, $${i + 3}`)
      .join('');
    const uid = ++n;
    const res = await pool.query(
      `INSERT INTO messages (account_id, uid, folder, subject, snippet${cols}) VALUES ($1, $2, 'INBOX', 's', ''${params}) RETURNING id`,
      [accountId, uid, ...Object.values(extra)],
    );
    return { id: res.rows[0].id as string, accountId, folder: 'INBOX', uid };
  };
  const row = async (id: string) =>
    (await pool.query('SELECT body_html, body_text, snippet FROM messages WHERE id = $1', [id])).rows[0];

  const serviceOver = (
    fake: ReturnType<typeof fakeBodyClient>,
    fresh?: ReturnType<typeof fakeBodyClient>,
  ) => {
    const used: string[] = [];
    const svc = createBodyService({
      db,
      withClient: async (_a, fn) => {
        used.push('pooled');
        return fn(fake.client);
      },
      ...(fresh && {
        withFreshClient: async <T>(_a: string, fn: (c: ImapFlow) => Promise<T>) => {
          used.push('fresh');
          return fn(fresh.client);
        },
      }),
      log: { warn: vi.fn() },
    });
    return { svc, used };
  };

  beforeAll(async () => {
    const u = await pool.query(
      `INSERT INTO users (username, password_hash) VALUES ('body-test-' || gen_random_uuid(), 'x') RETURNING id`,
    );
    const a = await pool.query(
      `INSERT INTO email_accounts (user_id, name, email_address) VALUES ($1, 't', 'b@example.org') RETURNING id`,
      [u.rows[0].id],
    );
    accountId = a.rows[0].id;
  });
  afterAll(async () => {
    await db.destroy();
  });

  it('backfill targets empty bodies, newest first, never drafts, Trash or Junk, nor what was already tried', async () => {
    const acc = (
      await pool.query(
        `INSERT INTO email_accounts (user_id, name, email_address) SELECT user_id, 'bf', 'bf@example.org' FROM email_accounts WHERE id = $1 RETURNING id`,
        [accountId],
      )
    ).rows[0].id as string;
    for (const [path, special] of [
      ['Papierkorb', '\\Trash'],
      ['Weg', '\\Junk'],
      ['Entwürfe', '\\Drafts'],
      ['Corbeille', null],
      ['Pourriels', null],
      ['Archive', null],
    ] as const) {
      await pool.query(`INSERT INTO folders (account_id, name, path, special_use) VALUES ($1, $2, $2, $3)`, [
        acc,
        path,
        special,
      ]);
    }
    let uid = 0;
    const put = async (folder: string, date: string, extra = '') =>
      (
        await pool.query(
          `INSERT INTO messages (account_id, uid, folder, subject, snippet, date, flags${extra ? ', body_text' : ''}) VALUES ($1, $2, $3, 's', '', $4, '[]'${extra ? `, '${extra}'` : ''}) RETURNING id`,
          [acc, ++uid, folder, date],
        )
      ).rows[0].id as string;
    const old = await put('Archive', '2020-01-01');
    const recent = await put('INBOX', '2024-01-01');
    await put('Archive', '2023-01-01', 'already stored');
    for (const f of ['Papierkorb', 'Weg', 'Entwürfe', 'Corbeille', 'Pourriels']) await put(f, '2025-01-01');
    const flagged = await put('INBOX', '2025-06-01');
    await pool.query(`UPDATE messages SET flags = '["\\\\Draft"]' WHERE id = $1`, [flagged]);

    const got = await missingBodies(db, acc, 10, new Set());
    expect(got.map((r) => r.id)).toEqual([recent, old]);
    expect((await missingBodies(db, acc, 10, new Set([recent]))).map((r) => r.id)).toEqual([old]);
  });

  it('the body indexer takes the empty bodies of the account newest first, not the left out ones, nor the tried ones', async () => {
    const mk = async (name: string) =>
      (
        await pool.query(
          `INSERT INTO email_accounts (user_id, name, email_address) SELECT user_id, $1::text, $1::text || '@example.org' FROM email_accounts WHERE id = $2 RETURNING id`,
          [name, accountId],
        )
      ).rows[0].id as string;
    const [a, other] = [await mk('bi-a'), await mk('bi-b')];
    let uid = 0;
    const put = async (acc: string, date: string, body = false) =>
      (
        await pool.query(
          `INSERT INTO messages (account_id, uid, folder, subject, snippet, date, flags${body ? ', body_text' : ''}) VALUES ($1, $2, 'INBOX', 's', '', $3, '[]'${body ? ", 'x'" : ''}) RETURNING id`,
          [acc, ++uid, date],
        )
      ).rows[0].id as string;
    const [newest, middle, oldest, left] = [
      await put(a, '2025-03-01'),
      await put(a, '2025-02-01'),
      await put(a, '2025-01-01'),
      await put(a, '2025-04-01'),
    ];
    await put(a, '2025-05-01', true);
    const foreign = await put(other, '2025-06-01');
    // a message of another account that is left out must not hide one of this account
    await pool.query(
      `INSERT INTO body_index_skips (message_id, account_id, reason) VALUES ($1, $2, 'gone'), ($3, $4, 'gone')`,
      [left, a, foreign, other],
    );
    const ids = async (tried: string[] = []) =>
      (await bodyIndexCandidates(db, a, 10, new Set(tried))).map((r) => r.id);
    expect(await ids()).toEqual([newest, middle, oldest]);
    expect(await ids([newest])).toEqual([middle, oldest]);
  });

  it('downloads, sanitizes before storing, derives a snippet, and the second open never touches IMAP', async () => {
    const ref = await insert();
    const fake = fakeBodyClient(htmlStructure, { '1': Buffer.from(HTML) });
    const { svc } = serviceOver(fake);
    const first = await svc.fetchBody(ref);
    expect(first.html).toContain('<b>world</b>');
    expect(first.html).not.toContain('script');
    expect(first.snippet).toBe('Hello world');
    const stored = await row(ref.id);
    expect(stored.body_html).not.toContain('script');
    expect(stored.body_html).toContain(CIDS_SETTLED);
    expect(first.html).not.toContain('mf-cids-settled');
    const callsBefore = fake.calls.length;
    const second = await svc.fetchBody(ref);
    expect(fake.calls.length).toBe(callsBefore);
    expect(second.html).toBe(first.html);
  });

  it('logs what the sanitizer gave up on once, with the mail ids and no content, and counts it', async () => {
    const hostile = `<p>secret-text</p>${'<div>'.repeat(700)}`;
    const ref = await insert();
    const warn = vi.fn();
    const fake = fakeBodyClient(htmlStructure, { '1': Buffer.from(hostile) });
    const svc = createBodyService({ db, withClient: async (_a, fn) => fn(fake.client), log: { warn } });
    await svc.fetchBody(ref);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[0]).toMatchObject({
      accountId,
      folder: 'INBOX',
      uid: ref.uid,
      kinds: { 'html-sanitized-degraded': 1 },
    });
    expect(JSON.stringify(warn.mock.calls)).not.toContain('secret-text');
    expect(svc.parseWarningCounts(accountId)).toEqual({ 'html-sanitized-degraded': 1 });
  });

  it('logs nothing for a clean mail', async () => {
    const ref = await insert();
    const warn = vi.fn();
    const fake = fakeBodyClient(htmlStructure, { '1': Buffer.from(HTML) });
    const svc = createBodyService({ db, withClient: async (_a, fn) => fn(fake.client), log: { warn } });
    await svc.fetchBody(ref);
    expect(warn).not.toHaveBeenCalled();
    expect(svc.parseWarningCounts(accountId)).toEqual({});
  });

  it('fetches again a stored body whose cid: references were never settled', async () => {
    const ref = await insert({ body_html: '<img src="cid:x">' });
    const fake = fakeBodyClient(htmlStructure, { '1': Buffer.from('<p>fresh</p>') });
    const body = await serviceOver(fake).svc.fetchBody(ref);
    expect(body.html).toContain('fresh');
  });

  it('does not overwrite a body stored by someone else while it was fetching', async () => {
    const ref = await insert();
    const fake = fakeBodyClient(htmlStructure, { '1': Buffer.from('<p>mine</p>') });
    const svc = createBodyService({
      db,
      withClient: async (_a, fn) => {
        const out = await fn(fake.client);
        await pool.query(`UPDATE messages SET body_html = '<p>theirs</p>' WHERE id = $1`, [ref.id]);
        return out;
      },
      log: { warn: vi.fn() },
    });
    await svc.fetchBody(ref);
    expect((await row(ref.id)).body_html).toBe('<p>theirs</p>');
  });

  it('serves the same pgp from the row as from the download, and lists encrypted mail as the marker', async () => {
    const armor = '-----BEGIN PGP MESSAGE-----\n\nhF4DpxmJK1STyiUSAQdA\n-----END PGP MESSAGE-----\n';
    const mime: StructNode = {
      type: 'multipart/encrypted',
      parameters: { protocol: 'application/pgp-encrypted', boundary: 'b' },
      childNodes: [
        { part: '1', type: 'application/pgp-encrypted', size: 12 },
        { part: '2', type: 'application/octet-stream', size: 600, parameters: { name: 'encrypted.asc' } },
      ],
    };
    const ref = await insert();
    const { svc } = serviceOver(fakeBodyClient(mime, { '2': Buffer.from(armor) }));
    const first = await svc.fetchBody(ref);
    expect(first.pgp).toBe('encrypted');
    expect(first.snippet).toBe(PGP_ENCRYPTED_SNIPPET);
    expect((await row(ref.id)).snippet).toBe(PGP_ENCRYPTED_SNIPPET);
    const cached = await svc.fetchBody(ref);
    expect(cached.pgp).toBe('encrypted');

    const inline = await insert();
    const text: StructNode = {
      part: '1',
      type: 'text/plain',
      size: armor.length,
      parameters: { charset: 'us-ascii' },
    };
    const { svc: s2 } = serviceOver(fakeBodyClient(text, { '1': Buffer.from(armor) }));
    expect((await s2.fetchBody(inline)).pgp).toBe('encrypted');
    expect((await s2.fetchBody(inline)).pgp).toBe('encrypted');
    expect((await row(inline.id)).snippet).toBe(PGP_ENCRYPTED_SNIPPET);

    const signedRef = await insert();
    const signed: StructNode = {
      type: 'multipart/signed',
      parameters: { protocol: 'application/pgp-signature', micalg: 'pgp-sha256', boundary: 's' },
      childNodes: [
        { part: '1', type: 'text/plain', size: 9, parameters: { charset: 'us-ascii' } },
        { part: '2', type: 'application/pgp-signature', size: 200, parameters: { name: 'signature.asc' } },
      ],
    };
    const { svc: s3 } = serviceOver(fakeBodyClient(signed, { '1': Buffer.from('Signed hi') }));
    expect((await s3.fetchBody(signedRef)).pgp).toBe('signed');
    expect((await s3.fetchBody(signedRef)).pgp).toBe('signed');

    const plainRef = await insert();
    const { svc: s4 } = serviceOver(fakeBodyClient(htmlStructure, { '1': Buffer.from(HTML) }));
    expect((await s4.fetchBody(plainRef)).pgp).toBeNull();
    expect((await s4.fetchBody(plainRef)).pgp).toBeNull();
  });

  it('retries once over a fresh login after a dropped connection', async () => {
    const ref = await insert();
    const broken = fakeBodyClient(htmlStructure, {}, { failFirst: new Error('read ECONNRESET') });
    const fresh = fakeBodyClient(htmlStructure, { '1': Buffer.from('<p>ok</p>') });
    const { svc, used } = serviceOver(broken, fresh);
    expect((await svc.fetchBody(ref)).html).toContain('ok');
    expect(used).toEqual(['pooled', 'fresh']);
  });

  it('a background fetch takes the low-priority path, retry included, and is not user activity', async () => {
    const used: string[] = [];
    const over =
      (name: string, fake: ReturnType<typeof fakeBodyClient>) =>
      async <T>(_a: string, fn: (c: ImapFlow) => Promise<T>) => {
        used.push(name);
        return fn(fake.client);
      };
    const broken = fakeBodyClient(htmlStructure, {}, { failFirst: new Error('read ECONNRESET') });
    const good = fakeBodyClient(htmlStructure, { '1': Buffer.from('<p>ok</p>') });
    const svc = createBodyService({
      db,
      withClient: over('pooled', good),
      withFreshClient: over('fresh', good),
      withBackgroundClient: over('bg-pooled', broken),
      withBackgroundFreshClient: over('bg-fresh', good),
      log: { warn: vi.fn() },
    });
    expect((await svc.fetchBody(await insert(), { background: true })).html).toContain('ok');
    expect(used).toEqual(['bg-pooled', 'bg-fresh']);
    expect(svc.lastUserActivity()).toBe(0);
    used.length = 0;
    await svc.fetchBody(await insert());
    expect(used).toEqual(['pooled']);
    expect(svc.lastUserActivity()).toBeGreaterThan(0);
  });

  it('refuses to download when the server renumbered the folder since the row was read', async () => {
    const ref = await insert();
    const fake = fakeBodyClient(
      htmlStructure,
      { '1': Buffer.from('<p>someone else</p>') },
      { uidValidity: 8 },
    );
    const { svc } = serviceOver(fake);
    await expect(svc.fetchBody({ ...ref, uidValidity: 7 })).rejects.toBeInstanceOf(BodyUidValidityError);
    expect(fake.calls).not.toContain('fetchOne');
    expect((await row(ref.id)).body_html).toBeNull();
    expect((await svc.fetchBody({ ...ref, uidValidity: 8 })).html).toContain('someone else');
  });

  it('a ref without UIDVALIDITY (prefetch, warm) is checked against the folder row', async () => {
    const ref = await insert();
    await pool.query(
      `INSERT INTO folders (account_id, path, name, uid_validity) VALUES ($1, 'INBOX', 'INBOX', 7)
       ON CONFLICT (account_id, path) DO UPDATE SET uid_validity = 7`,
      [accountId],
    );
    try {
      const fake = fakeBodyClient(
        htmlStructure,
        { '1': Buffer.from('<p>someone else</p>') },
        { uidValidity: 8 },
      );
      const { svc } = serviceOver(fake);
      await expect(svc.fetchBody(ref, { background: true })).rejects.toBeInstanceOf(BodyUidValidityError);
      expect(fake.calls).not.toContain('fetchOne');
      expect((await row(ref.id)).body_html).toBeNull();
    } finally {
      await pool.query(`DELETE FROM folders WHERE account_id = $1 AND path = 'INBOX'`, [accountId]);
    }
  });

  it('does not retry an error that is not transient', async () => {
    const ref = await insert();
    const broken = fakeBodyClient(htmlStructure, {}, { failFirst: new Error('Authentication failed') });
    const fresh = fakeBodyClient(htmlStructure, { '1': Buffer.from('<p>ok</p>') });
    const { svc, used } = serviceOver(broken, fresh);
    await expect(svc.fetchBody(ref)).rejects.toThrow('Authentication failed');
    expect(used).toEqual(['pooled']);
  });

  it('answers empty, and stores nothing, when the retry only says "Command failed"', async () => {
    const ref = await insert();
    const broken = fakeBodyClient(htmlStructure, {}, { failFirst: new Error('socket hang up') });
    const fresh = fakeBodyClient(htmlStructure, {}, { failFirst: new Error('Command failed') });
    const body = await serviceOver(broken, fresh).svc.fetchBody(ref);
    expect(body).toMatchObject({ html: null, text: null, attachments: [] });
    expect((await row(ref.id)).body_html).toBeNull();
  });

  // Outlook with a winmail.dat: the text is in part 1, the TNEF in part 2 (an anonymized copy of a reported
  // message's BODYSTRUCTURE). The old backend's sync stored the attachment list before any body was fetched.
  const TNEF_TEXT =
    'Bonjour,\n\nVoici le résumé de la séance de jeudi.\n\nMeilleures salutations\nA. Exemple\n';
  const tnefMail: StructNode = {
    type: 'multipart/mixed',
    parameters: { boundary: 'b' },
    childNodes: [
      { part: '1', type: 'text/plain', parameters: { charset: 'utf-8' }, encoding: '8bit', size: 1302 },
      {
        part: '2',
        type: 'application/ms-tnef',
        parameters: { name: 'winmail.dat' },
        encoding: 'base64',
        size: 84142,
        disposition: 'attachment',
        dispositionParameters: { filename: 'winmail.dat' },
      },
    ],
  };
  const tnefListed = {
    part: '2',
    size: 84142,
    type: 'application/ms-tnef',
    encoding: 'base64',
    filename: 'winmail.dat',
    disposition: 'attachment',
  };

  it('fetches the text of a row the old sync left with only its attachment list, then serves it stored', async () => {
    const ref = await insert({ attachments: JSON.stringify([tnefListed]) });
    const fake = fakeBodyClient(tnefMail, { '1': Buffer.from(TNEF_TEXT) }, { charsets: { '1': 'utf-8' } });
    const { svc } = serviceOver(fake);
    const body = await svc.fetchBody(ref);
    expect(body.text).toBe(TNEF_TEXT);
    expect(body.attachments).toEqual([tnefListed]);
    expect((await row(ref.id)).body_text).toBe(TNEF_TEXT);
    expect((await svc.fetchBody(ref)).text).toBe(TNEF_TEXT);
    expect(fake.calls.filter((c) => c === 'fetchOne')).toHaveLength(1);
  });

  it('fetches a body of attachments only once, and serves it without a text', async () => {
    const ref = await insert();
    const fileOnly: StructNode = {
      part: '1',
      type: 'application/pdf',
      parameters: { name: 'scan.pdf' },
      encoding: 'base64',
      size: 900,
      disposition: 'attachment',
      dispositionParameters: { filename: 'scan.pdf' },
    };
    const fake = fakeBodyClient(fileOnly, {});
    const { svc } = serviceOver(fake);
    expect(await svc.fetchBody(ref)).toMatchObject({ html: null, text: null, attachments: [{ part: '1' }] });
    expect(await svc.fetchBody(ref)).toMatchObject({ html: null, text: null, attachments: [{ part: '1' }] });
    expect(fake.calls.filter((c) => c === 'fetchOne')).toHaveLength(1);
  });

  it('prefetches recent unread mail without a body and skips read mail', async () => {
    const unread = await insert({ is_read: false, date: '2026-12-01T10:00:00Z' });
    const read = await insert({ is_read: true, date: '2026-12-01T11:00:00Z' });
    const fake = fakeBodyClient(htmlStructure, { '1': Buffer.from('<p>pre</p>') });
    const { svc } = serviceOver(fake);
    const out = await prefetchRecentBodies({ db, bodies: svc, log: silent, now: () => 1e12 }, accountId, {
      limit: 500,
    });
    expect(out.stopped).toBe('done');
    expect((await row(unread.id)).body_html).toContain('pre');
    expect((await row(read.id)).body_html).toBeNull();
  });
});
