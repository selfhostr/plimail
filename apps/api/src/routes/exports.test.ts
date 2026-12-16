// exports.start, exports.get and exports.download (specs/api/exports.md): the archive's content, that no
// secret reaches it, one job at a time, the limits, the lifetime and ownership.
import { exportsRoutes } from '@plimail/contract';
import { encrypt } from '@plimail/core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { unpackArchive } from '../backup/archive.ts';
import { upsertEvent } from '../calendar/store.ts';
import { addUser, createPgliteDb, type PgliteDb } from '../calendar/testDb.ts';
import { ics } from '../calendar/testKit.ts';
import type { RouteModule } from '../route.ts';
import { createTestApp, createTestDeps, jsonOf, loginCookie, type TestDeps } from '../testing.ts';
import { EXPORT_TTL_MS, EXPORTS_PER_HOUR, ExportBuilds, exportRoutes } from './exports.ts';

const XRW = { 'X-Requested-With': 'Plimail' };
const ALL = ['settings', 'contacts', 'calendar', 'rules'];

// Values that must never be found in an archive.
const SECRETS = [
  'HASH-SECRET-ann',
  'TOTP-SECRET-ann',
  'PIN-HASH-ann',
  'IMAP-PASSWORD-ann',
  'SMTP-PASSWORD-ann',
  'OAUTH-ACCESS-ann',
  'OAUTH-REFRESH-ann',
  'PGP-PRIVATE-KEY-ann',
  'API-TOKEN-HASH-ann',
  'CALDAV-PASSWORD-ann',
  'CARDDAV-PASSWORD-ann',
  'PREFERENCE-TOKEN-ann',
];

let pg: PgliteDb;
beforeAll(async () => {
  pg = await createPgliteDb();
});
afterAll(() => pg.close());

describe('/api/exports', () => {
  let deps: TestDeps;
  let ann: string;
  let bob: string;
  let cookies: Record<'ann' | 'bob', string>;
  let call: (
    method: string,
    path: string,
    body?: unknown,
    as?: 'ann' | 'bob',
  ) => Response | Promise<Response>;

  const start = (scopes: unknown = ALL, as: 'ann' | 'bob' = 'ann') =>
    call('POST', '/api/exports', { scopes }, as);

  /** Polls until the job leaves queued/running. */
  async function finished(id: string, as: 'ann' | 'bob' = 'ann') {
    for (let i = 0; i < 200; i++) {
      const job = await jsonOf(await call('GET', `/api/exports/${id}`, undefined, as));
      if (job.status !== 'queued' && job.status !== 'running') return job;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error('the export never finished');
  }

  async function files(id: string): Promise<Map<string, string>> {
    const res = await call('GET', `/api/exports/${id}/download`);
    expect(res.status).toBe(200);
    const unpacked = await unpackArchive(Buffer.from(await res.arrayBuffer()));
    return new Map([...unpacked].map(([k, v]) => [k, v.toString('utf8')]));
  }

  beforeEach(async () => {
    for (const t of ['users', 'carddav_accounts', 'caldav_accounts']) {
      await pg.pool.query(`DELETE FROM ${t}`);
    }
    deps = createTestDeps();
    deps.db = pg.db;
    ann = await addUser(pg.db, 'ann', { password_hash: 'HASH-SECRET-ann' });
    bob = await addUser(pg.db, 'bob');
    deps.users.add(ann);
    deps.users.add(bob);
    cookies = {
      ann: await loginCookie(deps, { userId: ann }),
      bob: await loginCookie(deps, { userId: bob }),
    };
    connect();
  });

  /** Points `call` at an app with these route modules (default: all of them). */
  function connect(routes?: RouteModule[]) {
    const { app } = createTestApp(deps, routes ? { routes } : {});
    call = (method, path, body, as = 'ann') =>
      app.request(path, {
        method,
        headers: {
          cookie: cookies[as],
          ...(method === 'GET' ? {} : XRW),
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
  }

  /** Everything an account holds, secrets included, for ann; a little of it for bob. */
  async function seed() {
    const key = deps.calendar.encryptionKey;
    await pg.pool.query(
      `UPDATE users SET totp_secret = 'TOTP-SECRET-ann', totp_enabled = true, lock_pin_hash = 'PIN-HASH-ann',
         display_name = 'Ann Example',
         preferences = '{"language":"fr","apiToken":"PREFERENCE-TOKEN-ann"}'::jsonb WHERE id = $1`,
      [ann],
    );
    const account = await pg.db
      .insertInto('email_accounts')
      .values({
        user_id: ann,
        name: 'Ann mail',
        email_address: 'ann@example.org',
        imap_host: 'imap.example.org',
        smtp_host: 'smtp.example.org',
        auth_user: 'ann@example.org',
        auth_pass: encrypt('IMAP-PASSWORD-ann', key) as string,
        smtp_auth_pass: encrypt('SMTP-PASSWORD-ann', key) as string,
        oauth_access_token: 'OAUTH-ACCESS-ann',
        oauth_refresh_token: 'OAUTH-REFRESH-ann',
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await pg.db
      .insertInto('account_aliases')
      .values({ account_id: account.id, name: 'Ann alias', email: 'alias@example.org' })
      .execute();
    await pg.db.insertInto('signatures').values({ user_id: ann, name: 'Work', html: '<p>Ann</p>' }).execute();
    await pg.db
      .insertInto('pgp_keys')
      .values({
        user_id: ann,
        fingerprint: 'AAAA',
        armored_public: 'PUBLIC',
        armored_private: 'PGP-PRIVATE-KEY-ann',
      })
      .execute();
    await pg.db
      .insertInto('api_tokens')
      .values({
        user_id: ann,
        name: 'cli',
        token_hash: 'API-TOKEN-HASH-ann',
        expires_at: new Date(Date.now() + 1e9),
        confirmed_with: 'password',
      })
      .execute();
    await pg.db
      .insertInto('inbox_rules')
      .values({
        user_id: ann,
        name: 'News to folder',
        conditions: JSON.stringify([{ field: 'from', op: 'contains', value: 'news@' }]),
        actions: JSON.stringify([{ type: 'move', value: 'News' }]),
      })
      .execute();
    await pg.db
      .insertInto('block_list')
      .values({ user_id: ann, email_address: 'spam@example.net' })
      .execute();
    const book = await pg.db
      .insertInto('address_books')
      .values({ user_id: ann })
      .returning('id')
      .executeTakeFirstOrThrow();
    await pg.db
      .insertInto('contacts')
      .values([
        {
          address_book_id: book.id,
          user_id: ann,
          uid: 'c1',
          display_name: 'Carla Contact',
          emails: JSON.stringify([{ value: 'carla@example.org', type: 'work' }]),
        },
        { address_book_id: book.id, user_id: ann, uid: 'c2', display_name: 'Auto Saved', is_auto: true },
      ])
      .execute();
    const dav = await pg.db
      .insertInto('caldav_accounts')
      .values({
        user_id: ann,
        name: 'Cal',
        server_url: 'https://dav.example.org/',
        username: 'ann',
        password: 'CALDAV-PASSWORD-ann',
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    const cal = await pg.db
      .insertInto('calendars')
      .values({ account_id: dav.id, user_id: ann, url: 'https://dav.example.org/work/', name: 'Work' })
      .returning('id')
      .executeTakeFirstOrThrow();
    await upsertEvent(pg.db, {
      calendarId: cal.id,
      userId: ann,
      href: 'https://dav.example.org/work/e1.ics',
      etag: '"1"',
      ical: ics({ uid: 'event-ann-1', summary: 'Ann standup' }),
    });
    await pg.pool.query(
      `INSERT INTO carddav_accounts (id, user_id, name, server_url, username, password)
       VALUES ('11111111-1111-4111-8111-111111111111', $1, 'Remote', 'https://card.example.org/', 'ann', 'CARDDAV-PASSWORD-ann')`,
      [ann],
    );
    // Bob has data too: none of it may reach ann's archive.
    await pg.db
      .insertInto('signatures')
      .values({ user_id: bob, name: 'Bob only', html: '<p>Bob</p>' })
      .execute();
    await pg.db
      .insertInto('block_list')
      .values({ user_id: bob, email_address: 'bob-block@example.net' })
      .execute();
  }

  it('needs a session', async () => {
    const { app } = createTestApp(deps);
    expect((await app.request('/api/exports/abc')).status).toBe(401);
    expect((await app.request('/api/exports', { method: 'POST', headers: XRW })).status).toBe(401);
    expect((await app.request('/api/exports/abc/download')).status).toBe(401);
  });

  it('registers the three routes of the contract', () => {
    expect(exportsRoutes.map((r) => r.id)).toEqual(['exports.start', 'exports.get', 'exports.download']);
  });

  it('refuses the mail scope, an unknown scope and an empty list', async () => {
    for (const scopes of [['mail'], ['settings', 'mail'], ['tasks'], [], 'settings', ['nope']]) {
      const res = await start(scopes);
      expect(res.status, JSON.stringify(scopes)).toBe(400);
    }
  });

  it('builds an archive of the user data and no mail', async () => {
    await seed();
    const res = await start();
    expect(res.status).toBe(200);
    const queued = await jsonOf(res);
    expect(queued).toMatchObject({ status: 'queued', progress: 0, size: null, error: null });
    const job = await finished(queued.id);
    expect(job).toMatchObject({ status: 'ready', progress: 100, error: null });
    expect(job.size).toBeGreaterThan(100);

    const download = await call('GET', `/api/exports/${queued.id}/download`);
    expect(download.headers.get('content-type')).toBe('application/gzip');
    expect(download.headers.get('content-disposition')).toMatch(
      /^attachment; filename="plimail-export-\d{4}-\d{2}-\d{2}\.tar\.gz"$/,
    );
    expect((await download.arrayBuffer()).byteLength).toBe(job.size);

    const f = await files(queued.id);
    expect([...f.keys()].sort()).toEqual([
      'calendars/01-work.ics',
      'contacts/contacts.vcf',
      'manifest.json',
      'readme.txt',
      'rules/blocked-senders.json',
      'rules/rules.json',
      'settings/accounts.json',
      'settings/aliases.json',
      'settings/profile.json',
      'settings/signatures.json',
    ]);
    const manifest = JSON.parse(f.get('manifest.json') as string);
    expect(manifest.scopes).toEqual(['calendar', 'contacts', 'rules', 'settings']);
    expect(manifest.counts).toMatchObject({
      accounts: 1,
      aliases: 1,
      signatures: 1,
      rules: 1,
      contacts: 1,
      calendars: 1,
      events: 1,
    });
    expect(manifest.mail).toMatch(/not included/);
    const accounts = JSON.parse(f.get('settings/accounts.json') as string);
    expect(accounts[0]).toMatchObject({ email_address: 'ann@example.org', imap_host: 'imap.example.org' });
    expect(JSON.parse(f.get('settings/profile.json') as string)).toEqual({
      username: 'ann',
      displayName: 'Ann Example',
      preferences: { language: 'fr' },
    });
    expect(
      JSON.parse(f.get('settings/signatures.json') as string).map((s: { name: string }) => s.name),
    ).toEqual(['Work']);
    expect(JSON.parse(f.get('rules/rules.json') as string)[0].name).toBe('News to folder');
    expect(JSON.parse(f.get('rules/blocked-senders.json') as string)[0].email_address).toBe(
      'spam@example.net',
    );
    expect(f.get('contacts/contacts.vcf')).toContain('Carla Contact');
    expect(f.get('contacts/contacts.vcf')).not.toContain('Auto Saved');
    expect(f.get('calendars/01-work.ics')).toContain('SUMMARY:Ann standup');
    // Nothing of another user.
    expect([...f.values()].join('\n')).not.toMatch(/Bob only|bob-block/);
  });

  it('puts no secret in the archive, compressed or not', async () => {
    await seed();
    const { id } = await jsonOf(await start());
    expect((await finished(id)).status).toBe('ready');
    const f = await files(id);
    const all = [...f.values()].join('\n');
    for (const secret of SECRETS) expect(all, secret).not.toContain(secret);
    expect(all).not.toMatch(/enc:v1/);
    const raw = Buffer.from(await (await call('GET', `/api/exports/${id}/download`)).arrayBuffer());
    for (const secret of SECRETS) expect(raw.includes(secret), secret).toBe(false);
  });

  it('holds only the scopes asked for', async () => {
    await seed();
    const { id } = await jsonOf(await start(['contacts']));
    expect((await finished(id)).status).toBe('ready');
    expect([...(await files(id)).keys()].sort()).toEqual([
      'contacts/contacts.vcf',
      'manifest.json',
      'readme.txt',
    ]);
  });

  it('answers 409 while an export of the same user runs, and lets the other user start', async () => {
    const first = await jsonOf(await start());
    const second = await start();
    expect(second.status).toBe(409);
    expect((await jsonOf(second)).code).toBe('export_running');
    expect((await start(ALL, 'bob')).status).toBe(200);
    await finished(first.id);
    expect((await start()).status).toBe(200);
  });

  it('answers 409 to a download before the archive is ready', async () => {
    const { id } = await jsonOf(await start());
    const res = await call('GET', `/api/exports/${id}/download`);
    expect(res.status).toBe(409);
    expect((await jsonOf(res)).code).toBe('export_not_ready');
    await finished(id);
  });

  it('limits how many archives a user starts per hour', async () => {
    for (let i = 0; i < EXPORTS_PER_HOUR; i++) {
      const res = await start(['rules']);
      expect(res.status).toBe(200);
      await finished((await jsonOf(res)).id);
    }
    const limited = await start(['rules']);
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0);
    expect((await start(['rules'], 'bob')).status).toBe(200);
  });

  it('keeps an export to its owner', async () => {
    const { id } = await jsonOf(await start());
    await finished(id);
    expect((await call('GET', `/api/exports/${id}`, undefined, 'bob')).status).toBe(404);
    expect((await call('GET', `/api/exports/${id}/download`, undefined, 'bob')).status).toBe(404);
    expect((await call('GET', `/api/exports/${id}`)).status).toBe(200);
    expect((await call('GET', '/api/exports/not-a-job')).status).toBe(404);
  });

  it('forgets an archive after a day', async () => {
    let t = Date.now();
    deps.auth.now = () => t;
    const { id } = await jsonOf(await start(['rules']));
    await finished(id);
    t += EXPORT_TTL_MS - 1000;
    expect((await call('GET', `/api/exports/${id}/download`)).status).toBe(200);
    t += 2000;
    expect((await call('GET', `/api/exports/${id}`)).status).toBe(404);
    expect((await call('GET', `/api/exports/${id}/download`)).status).toBe(404);
  });

  it('replaces the previous archive of the user with the new one', async () => {
    const a = await jsonOf(await start(['rules']));
    await finished(a.id);
    const b = await jsonOf(await start(['rules']));
    await finished(b.id);
    expect((await call('GET', `/api/exports/${a.id}`)).status).toBe(404);
    expect((await call('GET', `/api/exports/${b.id}`)).status).toBe(200);
  });

  describe('memory budget', () => {
    // Each build reserves the whole budget: one finished archive of another user already leaves no room.
    const tight = () =>
      connect([exportRoutes(new ExportBuilds(), { memoryBytes: 100_000, reserveBytes: 100_000 })]);

    it('refuses a start with 429 while another build holds the room, without spending the hourly limit', async () => {
      tight();
      const first = await jsonOf(await start(['rules']));
      const refused = await start(['rules'], 'bob');
      expect(refused.status).toBe(429);
      expect(Number(refused.headers.get('retry-after'))).toBe(30);
      expect((await jsonOf(refused)).error).toMatch(/too many export archives/);
      await finished(first.id);
      // ann's archive is not downloaded yet: it is kept, and bob waits until it expires
      const full = await start(['rules'], 'bob');
      expect(full.status).toBe(429);
      expect(Number(full.headers.get('retry-after'))).toBeGreaterThan(60 * 60);
      expect((await call('GET', `/api/exports/${first.id}`)).status).toBe(200);
      for (let i = 0; i < EXPORTS_PER_HOUR; i++) {
        expect((await start(['rules'], 'bob')).status).toBe(429);
      }
      // ann may still replace her own archive: it frees what it held
      const again = await start(['rules']);
      expect(again.status).toBe(200);
      await finished((await jsonOf(again)).id);
    });

    it('drops an archive already downloaded, oldest first, to make room', async () => {
      tight();
      const first = await jsonOf(await start(['rules']));
      await finished(first.id);
      expect((await call('GET', `/api/exports/${first.id}/download`)).status).toBe(200);
      const res = await start(['rules'], 'bob');
      expect(res.status).toBe(200);
      expect((await call('GET', `/api/exports/${first.id}`)).status).toBe(404);
      expect((await finished((await jsonOf(res)).id, 'bob')).status).toBe('ready');
    });

    it('holds many small archives under the default budget', async () => {
      const a = await jsonOf(await start(['rules']));
      const b = await jsonOf(await start(['rules'], 'bob'));
      expect((await finished(a.id)).status).toBe('ready');
      expect((await finished(b.id, 'bob')).status).toBe('ready');
    });
  });

  describe('shutdown', () => {
    it('aborts the builds under way, waits for them, and refuses new ones', async () => {
      const builds = new ExportBuilds();
      connect([exportRoutes(builds)]);
      const { id } = await jsonOf(await start(['rules']));
      expect(builds.pendingCount).toBe(1);
      expect(await builds.close(1000)).toBe(true);
      expect(builds.pendingCount).toBe(0);
      const job = await jsonOf(await call('GET', `/api/exports/${id}`));
      expect(job.status).toBe('failed');
      expect(job.error).toMatch(/restarting/);
      const refused = await start(['rules'], 'bob');
      expect(refused.status).toBe(429);
      expect((await jsonOf(refused)).error).toMatch(/restarting/);
    });

    it('reports a build that does not settle within the budget', async () => {
      const builds = new ExportBuilds();
      let release = () => {};
      builds.run(deps.log, () => new Promise<void>((r) => (release = r)));
      expect(await builds.close(10)).toBe(false);
      release();
      await builds.idle();
      expect(builds.pendingCount).toBe(0);
    });
  });
});
