import { createDb } from '@plimail/core';
import { CIDS_SETTLED } from '@plimail/mime';
import type { ImapFlow } from 'imapflow';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { fakeBodyClient } from './fakeBodyClient.testkit.ts';
import { prefetchRecentBodies } from './prefetch.ts';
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

  it('retries once over a fresh login after a dropped connection', async () => {
    const ref = await insert();
    const broken = fakeBodyClient(htmlStructure, {}, { failFirst: new Error('read ECONNRESET') });
    const fresh = fakeBodyClient(htmlStructure, { '1': Buffer.from('<p>ok</p>') });
    const { svc, used } = serviceOver(broken, fresh);
    expect((await svc.fetchBody(ref)).html).toContain('ok');
    expect(used).toEqual(['pooled', 'fresh']);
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
