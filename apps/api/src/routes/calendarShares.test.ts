// Calendar sharing (specs/api/calendar.md#sharing): shares by address, the public ICS link, and the calendars
// shared with the user. Ann owns the calendar, Bob is an account of the instance, Carol is only an address.
import { encrypt } from '@plimail/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { normalizeAddress, PROOF_VALID_MS } from '../accounts/addressVerification.ts';
import type { ProbeResult } from '../accounts/probe.ts';
import { backgroundIdle } from '../background.ts';
import { addressProved } from '../calendar/shareHolders.ts';
import * as shares from '../calendar/shares.ts';
import { addUser } from '../calendar/testDb.ts';
import { createKit, ics, type Kit, XRW } from '../calendar/testKit.ts';
import { adminCreateOrg, adminSetMember, insertMessage, openDirect } from '../chat/store.ts';
import { loginCookie, TEST_ENCRYPTION_KEY } from '../testing.ts';

let kit: Kit;
afterEach(async () => {
  await kit?.runtime().idle();
  await kit?.close();
});

// biome-ignore lint/suspicious/noExplicitAny: test helper reading loosely
const json = (res: Response): Promise<any> => res.json();

/** A mail account; `verified` (the default) also stores a proof of its address, as a confirmed code does. */
async function mailAccount(userId: string, email: string, verified = true): Promise<string> {
  const { id } = await kit.pg.db
    .insertInto('email_accounts')
    .values({
      user_id: userId,
      name: email,
      email_address: email,
      imap_host: 'imap.example.org',
      imap_port: 993,
      smtp_host: 'smtp.example.org',
      smtp_port: 465,
      auth_user: email,
      auth_pass: encrypt('pw', TEST_ENCRYPTION_KEY) as string,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  if (verified) await prove(id, userId, email);
  return id;
}

async function prove(accountId: string, userId: string, email: string, at = new Date()) {
  await kit.pg.pool.query(
    `INSERT INTO email_account_verifications (account_id, user_id, address, account_email, verified_at)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (account_id) DO UPDATE SET verified_at = EXCLUDED.verified_at`,
    [accountId, userId, normalizeAddress(email), email, at],
  );
}

/** Ann with a calendar holding a public and a private event, and Bob with a mail account. */
async function setup() {
  kit = await createKit();
  await mailAccount(kit.userId, 'ann@example.org');
  const cal = await kit.seedCalendar({ name: 'Family' });
  await kit.seedEvent(cal, 'a.ics', ics({ uid: 'pub-1', summary: 'Dinner' }));
  await kit.seedEvent(cal, 'b.ics', ics({ uid: 'priv-1', summary: 'Doctor', extra: ['CLASS:PRIVATE'] }));
  const bobId = await addUser(kit.pg.db, 'bob');
  kit.deps.users.add(bobId);
  await mailAccount(bobId, 'Bob@Example.org');
  await kit.pg.db.updateTable('users').set({ display_name: 'Bob B.' }).where('id', '=', bobId).execute();
  const bobCookie = await loginCookie(kit.deps, { userId: bobId });
  const asBob = (method: string, path: string, body?: unknown) =>
    kit.app.request(path, {
      method,
      headers: {
        cookie: bobCookie,
        ...(method === 'GET' ? {} : XRW),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const share = async (email: string, permission = 'read') =>
    kit.call('POST', `/api/calendar/calendars/${cal.calendarId}/shares`, { email, permission });
  const window = '/api/calendar/events?from=2099-03-01T00:00:00Z&to=2099-03-02T00:00:00Z';
  return { cal, asBob, share, window };
}

describe('calendar shares (owner side)', () => {
  it('adds a share by address, telling an account of the instance from a plain address', async () => {
    const { cal, share } = await setup();
    const bob = await share('  BOB@example.org ');
    expect(bob.status).toBe(200);
    expect(await json(bob)).toMatchObject({
      kind: 'user',
      email: 'bob@example.org',
      name: 'Bob B.',
      permission: 'read',
      status: 'pending',
    });
    const carol = await json(await share('carol@elsewhere.net'));
    expect(carol).toMatchObject({ kind: 'email', name: null, status: 'pending' });

    const list = await json(await kit.call('GET', `/api/calendar/calendars/${cal.calendarId}/shares`));
    expect(list.shares.map((s: { email: string }) => s.email)).toEqual([
      'bob@example.org',
      'carol@elsewhere.net',
    ]);
    expect(list.publicLink).toBeNull();
  });

  it('refuses a bad address, your own, a duplicate, and write access it cannot honor', async () => {
    const { cal, share } = await setup();
    expect((await share('not-an-address')).status).toBe(400);
    expect(await json(await share('ANN@example.org'))).toMatchObject({ code: 'own_address' });
    expect((await share('bob@example.org')).status).toBe(200);
    const dup = await share('Bob@example.org');
    expect(dup.status).toBe(409);
    expect((await json(dup)).code).toBe('already_shared');
    // A shared calendar is read-only here: saying so beats a "write" that quietly reads.
    const write = await share('carol@elsewhere.net', 'write');
    expect(write.status).toBe(400);
    expect((await json(write)).code).toBe('write_unavailable');
    const id = (await json(await kit.call('GET', `/api/calendar/calendars/${cal.calendarId}/shares`)))
      .shares[0].id;
    const patched = await kit.call('PATCH', `/api/calendar/calendars/${cal.calendarId}/shares/${id}`, {
      permission: 'write',
    });
    expect(patched.status).toBe(400);
    const same = await kit.call('PATCH', `/api/calendar/calendars/${cal.calendarId}/shares/${id}`, {
      permission: 'read',
    });
    expect(same.status).toBe(200);
  });

  it('removes a share and answers 404 for what is not the owner’s', async () => {
    const { cal, share, asBob } = await setup();
    const { id } = await json(await share('bob@example.org'));
    // Bob is the recipient, not the owner: the owner's routes do not know the calendar for him.
    expect((await asBob('GET', `/api/calendar/calendars/${cal.calendarId}/shares`)).status).toBe(404);
    expect((await asBob('DELETE', `/api/calendar/calendars/${cal.calendarId}/shares/${id}`)).status).toBe(
      404,
    );
    expect((await asBob('PUT', `/api/calendar/calendars/${cal.calendarId}/public-link`)).status).toBe(404);
    const gone = await kit.call('DELETE', `/api/calendar/calendars/${cal.calendarId}/shares/${id}`);
    expect(gone.status).toBe(200);
    expect((await kit.call('DELETE', `/api/calendar/calendars/${cal.calendarId}/shares/${id}`)).status).toBe(
      404,
    );
  });
});

describe('calendars shared with me', () => {
  it('shows an invitation, adds the calendar read-only once accepted, hides private events', async () => {
    const { cal, share, asBob, window } = await setup();
    const { id } = await json(await share('bob@example.org'));
    const pending = await json(await asBob('GET', '/api/calendar/shared-with-me'));
    expect(pending.calendars).toEqual([
      {
        id,
        calendarId: cal.calendarId,
        name: 'Family',
        color: expect.any(String),
        ownerName: null,
        ownerEmail: 'ann@example.org',
        ownerEmailVerified: true,
        permission: 'read',
        status: 'pending',
      },
    ]);
    // Not accepted yet: nothing of Ann's calendar is visible to Bob.
    expect(await json(await asBob('GET', '/api/calendar/calendars'))).toEqual([]);
    expect((await json(await asBob('GET', window))).events).toEqual([]);

    expect((await asBob('POST', `/api/calendar/shared-with-me/${id}`, { accept: true })).status).toBe(200);
    const calendars = await json(await asBob('GET', '/api/calendar/calendars'));
    expect(calendars).toHaveLength(1);
    expect(calendars[0]).toMatchObject({ id: cal.calendarId, name: 'Family', readOnly: true, visible: true });
    const events = (await json(await asBob('GET', window))).events;
    expect(events.map((e: { summary: string }) => e.summary)).toEqual(['Dinner']);
    expect(events[0].readOnly).toBe(true);
    // Writes stay the owner's: Bob cannot edit, move or delete an event of the shared calendar.
    const id0 = events[0].eventId;
    expect((await asBob('PATCH', `/api/calendar/events/${id0}`, { title: 'x' })).status).toBe(404);
    expect((await asBob('DELETE', `/api/calendar/events/${id0}`)).status).toBe(404);
    expect((await kit.call('DELETE', `/api/calendar/calendars/${cal.calendarId}/shares/${id}`)).status).toBe(
      200,
    );
    expect(await json(await asBob('GET', '/api/calendar/calendars'))).toEqual([]);
    expect((await json(await asBob('GET', window))).events).toEqual([]);
  });

  it('declining or leaving deletes the invitation; another user’s share id is 404', async () => {
    const { share, asBob, window } = await setup();
    const a = await json(await share('bob@example.org'));
    expect((await asBob('POST', `/api/calendar/shared-with-me/${a.id}`, { accept: false })).status).toBe(200);
    expect((await json(await asBob('GET', '/api/calendar/shared-with-me'))).calendars).toEqual([]);
    expect((await asBob('DELETE', `/api/calendar/shared-with-me/${a.id}`)).status).toBe(404);

    const b = await json(await share('bob@example.org'));
    // Ann owns the calendar, the share is not addressed to her.
    expect((await kit.call('POST', `/api/calendar/shared-with-me/${b.id}`, { accept: true })).status).toBe(
      404,
    );
    expect((await kit.call('DELETE', `/api/calendar/shared-with-me/${b.id}`)).status).toBe(404);
    await asBob('POST', `/api/calendar/shared-with-me/${b.id}`, { accept: true });
    expect((await json(await asBob('GET', window))).events).toHaveLength(1);
    expect((await asBob('DELETE', `/api/calendar/shared-with-me/${b.id}`)).status).toBe(200);
    expect((await json(await asBob('GET', window))).events).toEqual([]);
  });

  it('an address only a CalDAV server lists does not receive the share', async () => {
    const { share, asBob } = await setup();
    await share('eve@example.org');
    await kit.pg.db
      .insertInto('caldav_accounts')
      .values({
        user_id: (
          await kit.pg.db
            .selectFrom('users')
            .select('id')
            .where('username', '=', 'bob')
            .executeTakeFirstOrThrow()
        ).id,
        name: 'x',
        server_url: 'https://dav.example.org/',
        username: 'eve@example.org',
        password: 'x',
      })
      .execute();
    expect((await json(await asBob('GET', '/api/calendar/shared-with-me'))).calendars).toEqual([]);
  });
});

describe('who receives a share', () => {
  // A mail account's address is whatever its user typed: nothing proves it. The recipient is the user the
  // share was bound to when it was made, never whoever claims the address afterwards.
  async function mallory() {
    const id = await addUser(kit.pg.db, 'mallory');
    kit.deps.users.add(id);
    const cookie = await loginCookie(kit.deps, { userId: id });
    const as = (method: string, path: string, body?: unknown) =>
      kit.app.request(path, {
        method,
        headers: {
          cookie,
          ...(method === 'GET' ? {} : XRW),
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    return { id, as };
  }

  it('another user who adds the recipient’s address as an account of theirs gets nothing', async () => {
    const { share, asBob, window } = await setup();
    const { id } = await json(await share('bob@example.org'));
    const m = await mallory();
    await mailAccount(m.id, 'bob@example.org', false);
    await mailAccount(m.id, 'BOB@EXAMPLE.ORG', false);
    expect((await json(await m.as('GET', '/api/calendar/shared-with-me'))).calendars).toEqual([]);
    expect((await m.as('POST', `/api/calendar/shared-with-me/${id}`, { accept: true })).status).toBe(404);
    expect((await m.as('DELETE', `/api/calendar/shared-with-me/${id}`)).status).toBe(404);
    expect(await json(await m.as('GET', '/api/calendar/calendars'))).toEqual([]);
    expect((await json(await m.as('GET', window))).events).toEqual([]);
    // Bob still has it.
    expect((await json(await asBob('GET', '/api/calendar/shared-with-me'))).calendars).toHaveLength(1);
  });

  it('an alias with the address counts for nothing', async () => {
    const { share } = await setup();
    const m = await mallory();
    const acc = await mailAccount(m.id, 'mallory@example.org');
    await kit.pg.pool.query(
      "INSERT INTO account_aliases (account_id, name, email) VALUES ($1, 'Dave', 'dave@example.org')",
      [acc],
    );
    const { id, kind } = await json(await share('dave@example.org'));
    expect(kind).toBe('email');
    expect((await json(await m.as('GET', '/api/calendar/shared-with-me'))).calendars).toEqual([]);
    expect((await m.as('POST', `/api/calendar/shared-with-me/${id}`, { accept: true })).status).toBe(404);
  });

  it('a share to an address nobody proved waits: a typed address gets nothing, a proof gets it, pending', async () => {
    const { share } = await setup();
    const { id, kind } = await json(await share('dave@example.org'));
    expect(kind).toBe('email');
    const m = await mallory();
    const acc = await mailAccount(m.id, 'dave@example.org', false);
    expect((await json(await m.as('GET', '/api/calendar/shared-with-me'))).calendars).toEqual([]);
    expect((await m.as('POST', `/api/calendar/shared-with-me/${id}`, { accept: true })).status).toBe(404);
    // The code sent to dave@example.org came back: this user receives mail there.
    await prove(acc, m.id, 'dave@example.org');
    const listed = (await json(await m.as('GET', '/api/calendar/shared-with-me'))).calendars;
    expect(listed).toMatchObject([{ id, status: 'pending' }]);
  });

  it('a binding to a holder who never proved the address gives way to the one who proves it', async () => {
    const { share, cal } = await setup();
    const m = await mallory();
    const mAcc = await mailAccount(m.id, 'erin@example.org', false);
    const { id } = await json(await share('erin@example.org'));
    // As the 0019 backfill did: bound to the only holder of a typed address, and accepted by them.
    await kit.pg.pool.query('INSERT INTO calendar_share_recipients (share_id, user_id) VALUES ($1, $2)', [
      id,
      m.id,
    ]);
    await kit.pg.pool.query("UPDATE calendar_shares SET status = 'active' WHERE id = $1", [id]);
    expect((await json(await m.as('GET', '/api/calendar/shared-with-me'))).calendars).toEqual([]);
    expect((await m.as('DELETE', `/api/calendar/shared-with-me/${id}`)).status).toBe(404);
    expect(await json(await m.as('GET', '/api/calendar/calendars'))).toEqual([]);
    // Erin proves the address: the share is hers, pending, and Mallory's typed account still gets nothing.
    const erin = await addUser(kit.pg.db, 'erin');
    kit.deps.users.add(erin);
    await mailAccount(erin, 'erin@example.org');
    const erinCookie = await loginCookie(kit.deps, { userId: erin });
    const erinList = await json(
      await kit.app.request('/api/calendar/shared-with-me', { headers: { cookie: erinCookie } }),
    );
    expect(erinList.calendars).toMatchObject([{ id, status: 'pending' }]);
    const shares = await json(await kit.call('GET', `/api/calendar/calendars/${cal.calendarId}/shares`));
    expect(shares.shares).toMatchObject([{ email: 'erin@example.org', kind: 'user', status: 'pending' }]);
    // Even proving it later, Mallory does not take it over from Erin.
    await prove(mAcc, m.id, 'erin@example.org');
    expect((await json(await m.as('GET', '/api/calendar/shared-with-me'))).calendars).toEqual([]);
  });

  it('a proof that ended, or an address changed since, hides the share again', async () => {
    const { share, asBob } = await setup();
    await share('bob@example.org');
    expect((await json(await asBob('GET', '/api/calendar/shared-with-me'))).calendars).toHaveLength(1);
    await kit.pg.pool.query(
      "UPDATE email_accounts SET email_address = 'bob@example.org' WHERE email_address = 'Bob@Example.org'",
    );
    expect((await json(await asBob('GET', '/api/calendar/shared-with-me'))).calendars).toEqual([]);
    await kit.pg.pool.query(
      "UPDATE email_accounts SET email_address = 'Bob@Example.org' WHERE email_address = 'bob@example.org'",
    );
    await kit.pg.pool.query('UPDATE email_account_verifications SET verified_at = $1', [
      new Date(Date.now() - PROOF_VALID_MS - 60_000),
    ]);
    expect((await json(await asBob('GET', '/api/calendar/shared-with-me'))).calendars).toEqual([]);
  });

  it('an address two users proved goes to neither; one who only typed it does not count', async () => {
    const { share, asBob } = await setup();
    const m = await mallory();
    await mailAccount(m.id, 'bob@example.org', false);
    expect(await json(await share('bob@example.org'))).toMatchObject({ kind: 'user', name: 'Bob B.' });
    expect((await json(await asBob('GET', '/api/calendar/shared-with-me'))).calendars).toHaveLength(1);
    expect((await json(await m.as('GET', '/api/calendar/shared-with-me'))).calendars).toEqual([]);
    const both = await json(await share('team@example.org'));
    expect(both.kind).toBe('email');
    const bobId = (await kit.pg.pool.query("SELECT id FROM users WHERE username = 'bob'")).rows[0].id;
    await mailAccount(bobId, 'team@example.org');
    await mailAccount(m.id, 'team@example.org');
    expect((await json(await asBob('GET', '/api/calendar/shared-with-me'))).calendars).toHaveLength(1);
    expect((await json(await m.as('GET', '/api/calendar/shared-with-me'))).calendars).toEqual([]);
  });

  /** Bob has the calendar, accepted, with a proof a month old; Mallory adds the same address. */
  async function changedHands(server = 'imap.example.org') {
    const s = await setup();
    const bobId = (await kit.pg.pool.query("SELECT id FROM users WHERE username = 'bob'")).rows[0]
      .id as string;
    await kit.pg.pool.query('UPDATE email_account_verifications SET verified_at = $1 WHERE user_id = $2', [
      new Date(Date.now() - 30 * 86_400_000),
      bobId,
    ]);
    const { id } = await json(await s.share('bob@example.org'));
    await s.asBob('POST', `/api/calendar/shared-with-me/${id}`, { accept: true });
    const m = await mallory();
    const theirs = await mailAccount(m.id, 'bob@example.org', false);
    await kit.pg.pool.query('UPDATE email_accounts SET imap_host = $1 WHERE id = $2', [server, theirs]);
    const logins: { host: string; user: string; pass: string }[] = [];
    /** The new holder proves the address, `answer` being what the server says to the former one's password. */
    const proves = async (answer: ProbeResult | Error) => {
      kit.deps.mailAccounts.prober.imap = async (t) => {
        logins.push({ host: t.host, user: t.user, pass: t.pass });
        if (answer instanceof Error) throw answer;
        return answer;
      };
      await prove(theirs, m.id, 'bob@example.org');
      await addressProved(kit.deps, theirs, 'bob@example.org');
      await backgroundIdle();
    };
    const holds = async () => ({
      bob: (await json(await s.asBob('GET', s.window))).events.length,
      mallory: (await json(await m.as('GET', '/api/calendar/shared-with-me'))).calendars.map(
        (c: { status: string }) => c.status,
      ),
    });
    const notices = async () =>
      (await json(await kit.call('GET', '/api/notifications'))).notifications.map(
        (n: { kind: string; ref: string; title: string; detail: string }) => [
          n.kind,
          n.ref,
          n.title,
          n.detail,
        ],
      );
    const shares = `/api/calendar/calendars/${s.cal.calendarId}/shares`;
    return { ...s, id, bobId, m, proves, holds, notices, logins, shares };
  }
  const refused = {
    ok: false as const,
    code: 'auth_failed' as const,
    error: 'IMAP: [AUTHENTICATIONFAILED] Invalid credentials',
  };

  it('two people who read one mailbox keep what they have, whoever proves it last', async () => {
    const t = await changedHands();
    await t.proves({ ok: true });
    expect(await t.holds()).toEqual({ bob: 1, mallory: [] });
    expect(await t.notices()).toEqual([]);
    expect(t.logins).toEqual([{ host: 'imap.example.org', user: 'Bob@Example.org', pass: 'pw' }]);
    // Nothing moves by itself afterwards either.
    await json(await t.m.as('GET', '/api/calendar/shared-with-me'));
    await json(await t.asBob('GET', '/api/calendar/shared-with-me'));
    expect(await t.holds()).toEqual({ bob: 1, mallory: [] });
  });

  it('a former holder whose server refuses the password loses the calendar, and its owner is told', async () => {
    const t = await changedHands();
    await t.proves(refused);
    expect(await t.holds()).toEqual({ bob: 0, mallory: ['pending'] });
    expect(await t.notices()).toEqual([
      ['calendar_share', `moved:${t.cal.calendarId}`, 'Family', 'bob@example.org'],
    ]);
    expect((await t.asBob('POST', `/api/calendar/shared-with-me/${t.id}`, { accept: true })).status).toBe(
      404,
    );
  });

  // One case a test: each builds a database of its own, and six in one test ran past its time on a busy machine.
  const said = (error: string, code: 'auth_failed' | 'connection' = 'connection') => ({
    ok: false as const,
    code,
    error,
  });

  it.each([
    ['times out', said('IMAP connection timed out after 15s')],
    ['refuses the connection', said('IMAP: connect ECONNREFUSED 192.0.2.1:993')],
    ['is unavailable', said('IMAP: [UNAVAILABLE] Temporary authentication failure', 'auth_failed')],
    [
      'limits sign-ins',
      said('IMAP: [AUTHENTICATIONFAILED] Too many login attempts, try again later', 'auth_failed'),
    ],
    ['fails in the probe', new Error('boom')],
  ])('a server that %s ends nothing: the owner is asked', async (_, answer) => {
    const t = await changedHands();
    await t.proves(answer);
    expect(await t.holds()).toEqual({ bob: 1, mallory: [] });
    expect(await t.notices()).toEqual([
      ['calendar_share', `ask:${t.cal.calendarId}`, 'Family', 'bob@example.org'],
    ]);
  });

  it('a mailbox that opens on another server ends nothing: the owner is asked, and decides', async () => {
    // A mailbox that still opens, but on another server than the one the address was proved on.
    const t = await changedHands('imap.elsewhere.example');
    await t.proves({ ok: true });
    expect(await t.holds()).toEqual({ bob: 1, mallory: [] });
    expect((await t.notices())[0]?.[1]).toBe(`ask:${t.cal.calendarId}`);
    const [share] = (await json(await kit.call('GET', t.shares))).shares;
    expect(share).toMatchObject({ name: 'Bob B.', status: 'active', newHolder: { name: null } });
    const given = await kit.call('PATCH', `${t.shares}/${t.id}`, { permission: 'read', toNewHolder: true });
    expect(await json(given)).toMatchObject({ status: 'pending' });
    expect(await t.holds()).toEqual({ bob: 0, mallory: ['pending'] });
    expect((await json(await kit.call('GET', t.shares))).shares[0]).not.toHaveProperty('newHolder');
    // Asked again, there is nobody newer to give it to.
    await kit.call('PATCH', `${t.shares}/${t.id}`, { permission: 'read', toNewHolder: true });
    expect(await t.holds()).toEqual({ bob: 0, mallory: ['pending'] });
  });

  it('a former holder who removed the account loses the calendar at the next proof, and its owner is told', async () => {
    const t = await changedHands();
    await kit.pg.pool.query('DELETE FROM email_accounts WHERE user_id = $1', [t.bobId]);
    await t.proves(refused);
    expect(t.logins).toEqual([]);
    expect(await t.holds()).toEqual({ bob: 0, mallory: ['pending'] });
    expect((await t.notices())[0]?.[1]).toBe(`moved:${t.cal.calendarId}`);
  });

  it.each([
    [true, undefined],
    [false, 'ask'],
  ] as const)(
    'a sign-in without a password is live while its session is open, and unclear otherwise (%s)',
    async (connected, ref) => {
      const t = await changedHands();
      await kit.pg.pool.query("UPDATE email_accounts SET oauth_provider = 'google' WHERE user_id = $1", [
        t.bobId,
      ]);
      const { health } = kit.deps.engine;
      kit.deps.engine.health = (id) => ({ ...health.call(kit.deps.engine, id), connected });
      await t.proves(refused);
      expect(t.logins).toEqual([]);
      expect(await t.holds()).toEqual({ bob: 1, mallory: [] });
      expect((await t.notices())[0]?.[1].split(':')[0]).toBe(ref);
    },
  );

  it('a share stored with a non-ASCII domain as typed matches the proof of that address', async () => {
    const { cal } = await setup();
    const { rows } = await kit.pg.pool.query(
      "INSERT INTO calendar_shares (calendar_id, email) VALUES ($1, 'dave@bücher.example') RETURNING id",
      [cal.calendarId],
    );
    const m = await mallory();
    await mailAccount(m.id, 'Dave@BÜCHER.example');
    const listed = (await json(await m.as('GET', '/api/calendar/shared-with-me'))).calendars;
    expect(listed).toMatchObject([{ id: rows[0].id, status: 'pending' }]);
    const stored = await kit.pg.pool.query('SELECT email FROM calendar_shares WHERE id = $1', [rows[0].id]);
    expect(stored.rows).toEqual([{ email: 'dave@xn--bcher-kva.example' }]);
  });

  it('a failing binding update never fails a calendar read, nor the shared list', async () => {
    const { share, asBob, window } = await setup();
    const { id } = await json(await share('bob@example.org'));
    expect((await asBob('POST', `/api/calendar/shared-with-me/${id}`, { accept: true })).status).toBe(200);
    const spy = vi.spyOn(shares, 'syncSharesFor').mockRejectedValue(new Error('database gone'));
    try {
      expect((await asBob('GET', '/api/calendar/calendars')).status).toBe(200);
      const events = await json(await asBob('GET', window));
      expect(events.events.map((e: { summary: string }) => e.summary)).toContain('Dinner');
      const list = await asBob('GET', '/api/calendar/shared-with-me');
      expect(list.status).toBe(200);
      expect((await json(list)).calendars).toHaveLength(1);
      // Only the shared list tries it; the calendar reads never do.
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
  });

  it('shows the owner by an address they proved only', async () => {
    const { share, asBob } = await setup();
    await share('bob@example.org');
    await kit.pg.pool.query('DELETE FROM email_account_verifications WHERE user_id = $1', [kit.userId]);
    const [row] = (await json(await asBob('GET', '/api/calendar/shared-with-me'))).calendars;
    expect(row.ownerEmail).not.toBe('ann@example.org');
    expect(row.ownerEmailVerified).toBe(false);
  });
});

describe('public link', () => {
  it('serves a read-only ICS feed without a session, until it is revoked', async () => {
    const { cal } = await setup();
    const path = `/api/calendar/calendars/${cal.calendarId}/public-link`;
    const made = await json(await kit.call('PUT', path));
    expect(made.url).toMatch(/\/api\/calendar\/public\/[A-Za-z0-9_-]{43}\.ics$/);
    expect(await json(await kit.call('PUT', path))).toEqual(made);
    expect(
      (await json(await kit.call('GET', `/api/calendar/calendars/${cal.calendarId}/shares`))).publicLink,
    ).toEqual(made);

    const feedPath = new URL(made.url).pathname;
    const feed = await kit.app.request(feedPath);
    expect(feed.status).toBe(200);
    expect(feed.headers.get('content-type')).toContain('text/calendar');
    expect(feed.headers.get('cache-control')).toBe('private, no-cache');
    const text = await feed.text();
    expect(text).toContain('BEGIN:VCALENDAR');
    expect(text).toContain('SUMMARY:Dinner');
    expect(text).not.toContain('Doctor');
    expect(text).not.toContain('METHOD:REQUEST');

    expect((await kit.app.request('/api/calendar/public/short.ics')).status).toBe(404);
    expect((await kit.app.request(`/api/calendar/public/${'A'.repeat(43)}.ics`)).status).toBe(404);

    // Stored as a hash and an encrypted copy, never in clear.
    const token = /public\/(.+)\.ics$/.exec(made.url)?.[1] as string;
    const { rows } = await kit.pg.pool.query('SELECT * FROM calendar_public_links');
    expect(rows).toHaveLength(1);
    expect(rows[0].token).toBeNull();
    expect(rows[0].token_hash).toBe(shares.publicTokenHash(token));
    expect(rows[0].token_enc).toMatch(/^enc:v1:/);
    expect(JSON.stringify(rows)).not.toContain(token);

    expect((await kit.call('DELETE', path)).status).toBe(200);
    expect((await kit.app.request(feedPath)).status).toBe(404);
    const again = await json(await kit.call('PUT', path));
    expect(again.url).not.toBe(made.url);
  });
});

describe('public feed hardening', () => {
  async function feedLink() {
    const { cal } = await setup();
    const made = await json(await kit.call('PUT', `/api/calendar/calendars/${cal.calendarId}/public-link`));
    return { cal, feedPath: new URL(made.url).pathname };
  }
  const from = (ip: string, path: string, headers: Record<string, string> = {}) =>
    kit.app.request(path, { headers: { 'x-forwarded-for': ip, ...headers } });

  it('leaves out an event of a class it does not know, and keeps a public one', async () => {
    const { cal, feedPath } = await feedLink();
    const seed = (uid: string, line: string) =>
      kit.seedEvent(cal, `${uid}.ics`, ics({ uid, summary: uid, extra: [line] }));
    await seed('own-class', 'CLASS:X-PERSONAL');
    await seed('empty-class', 'CLASS:');
    await seed('folded-class', 'CLASS;X-A=b:PUB\r\n LICISH');
    await seed('open-class', 'CLASS;X-A=b:public');
    await seed('not-a-class', 'CLASSIFICATION:X');
    const text = await (await kit.app.request(feedPath)).text();
    expect(text).toContain('SUMMARY:open-class');
    expect(text).toContain('SUMMARY:not-a-class');
    expect(text).not.toMatch(/own-class|empty-class|folded-class/);
  });

  it('leaves out every instance of a private series, its exceptions included', async () => {
    const { cal, feedPath } = await feedLink();
    await kit.seedEvent(
      cal,
      'c.ics',
      [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'BEGIN:VEVENT',
        'UID:priv-series',
        'DTSTART:20990301T090000Z',
        'RRULE:FREQ=WEEKLY',
        'SUMMARY:Therapy',
        'CLASS:PRIVATE',
        'END:VEVENT',
        'BEGIN:VEVENT',
        'UID:priv-series',
        'RECURRENCE-ID:20990308T090000Z',
        'DTSTART:20990308T100000Z',
        'SUMMARY:Therapy moved',
        'END:VEVENT',
        'END:VCALENDAR',
        '',
      ].join('\r\n'),
    );
    const text = await (await kit.app.request(feedPath)).text();
    expect(text).toContain('SUMMARY:Dinner');
    expect(text).not.toContain('Therapy');
    expect(text).not.toContain('priv-series');
  });

  it('answers 304 to an If-None-Match naming the current ETag, 200 once the feed changes', async () => {
    const { cal, feedPath } = await feedLink();
    const first = await kit.app.request(feedPath);
    const etag = first.headers.get('etag') as string;
    expect(etag).toMatch(/^"[A-Za-z0-9_-]{43}"$/);
    const same = await kit.app.request(feedPath, { headers: { 'if-none-match': `"x", W/${etag}` } });
    expect(same.status).toBe(304);
    expect(same.headers.get('etag')).toBe(etag);
    expect(await same.text()).toBe('');
    expect((await kit.app.request(feedPath, { headers: { 'if-none-match': '"other"' } })).status).toBe(200);
    await kit.seedEvent(cal, 'd.ics', ics({ uid: 'pub-2', summary: 'Lunch' }));
    const changed = await kit.app.request(feedPath, { headers: { 'if-none-match': etag } });
    expect(changed.status).toBe(200);
    expect(changed.headers.get('etag')).not.toBe(etag);
    expect(await changed.text()).toContain('SUMMARY:Lunch');
  });

  it('limits fetches per link, whatever the address', async () => {
    const { feedPath } = await feedLink();
    for (let i = 0; i < 30; i++) expect((await from(`198.51.100.${i}`, feedPath)).status).toBe(200);
    const over = await from('198.51.100.200', feedPath);
    expect(over.status).toBe(429);
    expect(Number(over.headers.get('retry-after'))).toBeGreaterThan(0);
    expect((await json(over)).error).toMatch(/too many/i);
  });

  it('limits fetches per address, unknown tokens included', async () => {
    const { feedPath } = await feedLink();
    for (let i = 0; i < 60; i++) {
      expect(
        (await from('203.0.113.7', `/api/calendar/public/${String(i).padStart(43, 'A')}.ics`)).status,
      ).toBe(404);
    }
    expect((await from('203.0.113.7', feedPath)).status).toBe(429);
    expect((await from('203.0.113.8', feedPath)).status).toBe(200);
  });

  it('counts only misses per address: one address polling many known feeds is never throttled', async () => {
    const { feedPath } = await feedLink();
    const paths = [feedPath];
    for (const name of ['Work', 'Club']) {
      const cal = await kit.seedCalendar({ name, username: `${name}@example.org` });
      const made = await json(await kit.call('PUT', `/api/calendar/calendars/${cal.calendarId}/public-link`));
      paths.push(new URL(made.url).pathname);
    }
    // 75 fetches from one address (Google, Outlook), 25 per link
    for (let i = 0; i < 25; i++) {
      for (const p of paths) expect((await from('192.0.2.50', p)).status).toBe(200);
    }
  });

  it('answers 304 from the rows and the name, before loading the events', async () => {
    const { cal, feedPath } = await feedLink();
    const etag = (await kit.app.request(feedPath)).headers.get('etag') as string;
    const loads: string[] = [];
    const spy = vi.spyOn(shares, 'mergeIcs').mockImplementation(async (name) => {
      loads.push(name);
      return 'BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n';
    });
    try {
      expect((await kit.app.request(feedPath, { headers: { 'if-none-match': etag } })).status).toBe(304);
      expect(loads).toEqual([]);
    } finally {
      spy.mockRestore();
    }
    // a renamed calendar, a changed event or a removed one is a new feed
    await kit.pg.pool.query("UPDATE calendars SET display_name = 'Family 2' WHERE id = $1", [cal.calendarId]);
    const renamed = await kit.app.request(feedPath, { headers: { 'if-none-match': etag } });
    expect(renamed.status).toBe(200);
    const etag2 = renamed.headers.get('etag') as string;
    await kit.pg.pool.query(
      "UPDATE calendar_events SET updated_at = now() + interval '1 second' WHERE calendar_id = $1 AND href LIKE '%a.ics'",
      [cal.calendarId],
    );
    const edited = await kit.app.request(feedPath, { headers: { 'if-none-match': etag2 } });
    expect(edited.status).toBe(200);
    const etag3 = edited.headers.get('etag') as string;
    await kit.pg.pool.query("DELETE FROM calendar_events WHERE calendar_id = $1 AND href LIKE '%b.ics'", [
      cal.calendarId,
    ]);
    expect((await kit.app.request(feedPath, { headers: { 'if-none-match': etag3 } })).status).toBe(200);
  });
});

describe('share targets', () => {
  it('limits lookups per user', async () => {
    await setup();
    for (let i = 0; i < 30; i++)
      expect((await kit.call('GET', '/api/calendar/share-targets?q=bob')).status).toBe(200);
    const over = await kit.call('GET', '/api/calendar/share-targets?q=bob');
    expect(over.status).toBe(429);
    expect(over.headers.get('retry-after')).toBeTruthy();
  });

  it('counts a share made by address in the same limit', async () => {
    const { cal, share } = await setup();
    for (let i = 0; i < 29; i++) expect((await share(`nobody${i}@example.org`)).status).toBe(200);
    expect((await kit.call('GET', '/api/calendar/share-targets?q=bob%40example.org')).status).toBe(200);
    const over = await share('bob@example.org');
    expect(over.status).toBe(429);
    expect(over.headers.get('retry-after')).toBeTruthy();
    expect(JSON.stringify(await json(over))).not.toContain('Bob');
    const list = await json(await kit.call('GET', `/api/calendar/calendars/${cal.calendarId}/shares`));
    expect(list.shares).toHaveLength(29);
  });

  it('finds a verified address by its whole address only, never the asker', async () => {
    const { asBob } = await setup();
    const hit = await json(await kit.call('GET', '/api/calendar/share-targets?q=Bob%40example.org'));
    expect(hit).toEqual({ users: [{ name: 'Bob B.', email: 'bob@example.org' }] });
    // A fragment of an address or of a name lists nobody.
    for (const q of ['bob', 'B.', 'example.org', '%40example.org', 'bob%40example']) {
      expect((await json(await kit.call('GET', `/api/calendar/share-targets?q=${q}`))).users).toEqual([]);
    }
    expect(
      (await json(await kit.call('GET', '/api/calendar/share-targets?q=ann%40example.org'))).users,
    ).toEqual([]);
    expect((await json(await asBob('GET', '/api/calendar/share-targets?q=ann%40example.org'))).users).toEqual(
      [{ name: null, email: 'ann@example.org' }],
    );
  });

  it('never suggests an address nobody proved', async () => {
    await setup();
    const typed = await addUser(kit.pg.db, 'typed');
    await mailAccount(typed, 'ceo@example.org', false);
    expect(
      (await json(await kit.call('GET', '/api/calendar/share-targets?q=ceo%40example.org'))).users,
    ).toEqual([]);
  });
});

describe('public link sealing', () => {
  it('seals a clear token left by an older version: the feed and the dialog keep working', async () => {
    const { cal } = await setup();
    const token = 'L'.repeat(43);
    await kit.pg.pool.query(
      'INSERT INTO calendar_public_links (calendar_id, token, token_hash) VALUES ($1, $2, $3)',
      [cal.calendarId, token, shares.publicTokenHash(token)],
    );
    // Still usable before it is sealed.
    expect((await kit.app.request(`/api/calendar/public/${token}.ics`)).status).toBe(200);
    const before = await json(await kit.call('GET', `/api/calendar/calendars/${cal.calendarId}/shares`));
    expect(before.publicLink.url).toContain(token);

    expect(await shares.sealPublicLinkTokens(kit.pg.db, TEST_ENCRYPTION_KEY)).toBe(1);
    expect(await shares.sealPublicLinkTokens(kit.pg.db, TEST_ENCRYPTION_KEY)).toBe(0);
    const { rows } = await kit.pg.pool.query('SELECT token, token_enc FROM calendar_public_links');
    expect(rows[0].token).toBeNull();
    expect(JSON.stringify(rows)).not.toContain(token);
    expect((await kit.app.request(`/api/calendar/public/${token}.ics`)).status).toBe(200);
    const after = await json(await kit.call('GET', `/api/calendar/calendars/${cal.calendarId}/shares`));
    expect(after.publicLink.url).toBe(before.publicLink.url);
  });

  it('replaces a link sealed under another key, which cannot be shown', async () => {
    const { cal } = await setup();
    const path = `/api/calendar/calendars/${cal.calendarId}/public-link`;
    const made = await json(await kit.call('PUT', path));
    await kit.pg.pool.query('UPDATE calendar_public_links SET token_enc = $1', [
      encrypt('x'.repeat(43), 'ab'.repeat(32)) as string,
    ]);
    const list = await json(await kit.call('GET', `/api/calendar/calendars/${cal.calendarId}/shares`));
    expect(list.publicLink).toBeNull();
    const again = await json(await kit.call('PUT', path));
    expect(again.url).not.toBe(made.url);
    expect((await kit.app.request(new URL(again.url).pathname)).status).toBe(200);
    expect(await json(await kit.call('PUT', path))).toEqual(again);
  });
});

const said = (authorId: string, text: string) => ({
  authorId,
  authorName: '',
  webhookId: null,
  text,
  card: null,
  mentions: [],
});

describe('shares made by an external person of an organisation', () => {
  /** Ann is external in Bob's organisation; `meet` puts them in one conversation. */
  async function external() {
    const world = await setup();
    const { db, pool } = kit.pg;
    const bobId = (await pool.query("SELECT id FROM users WHERE username = 'bob'")).rows[0].id as string;
    const org = await adminCreateOrg(db, 'Workshop');
    await adminSetMember(db, org.id, bobId, 'admin');
    const shares = `/api/calendar/calendars/${world.cal.calendarId}/shares`;
    const list = async () => (await json(await kit.call('GET', shares))).shares;
    const targets = async (q: string) =>
      (await json(await kit.call('GET', `/api/calendar/share-targets?q=${encodeURIComponent(q)}`))).users;
    const inbox = async () =>
      (await json(await world.asBob('GET', '/api/calendar/shared-with-me'))).calendars;
    return {
      ...world,
      list,
      targets,
      inbox,
      shares,
      become: (role: 'external' | 'member') => adminSetMember(db, org.id, kit.userId, role),
      meet: () => openDirect(db, org.id, bobId, kit.userId),
      /** Ann opens the conversation and writes in it. */
      write: async () => {
        const id = await openDirect(db, org.id, kit.userId, bobId);
        await insertMessage(db, org.id, id, said(kit.userId, 'hello'));
        return id;
      },
      answer: (id: string) => insertMessage(db, org.id, id, said(bobId, 'yes?')),
    };
  }
  const plain = ({ id: _, email: __, ...rest }: Record<string, unknown>) => rest;

  it('answers for a member they share no conversation with as for an unknown address', async () => {
    const w = await external();
    await w.become('external');
    expect(await w.targets('bob@example.org')).toEqual(await w.targets('nobody@example.org'));
    const bob = await json(await w.share('bob@example.org'));
    const nobody = await json(await w.share('nobody@example.org'));
    expect(plain(bob)).toEqual(plain(nobody));
    expect(plain(bob)).toEqual({ kind: 'email', name: null, permission: 'read', status: 'pending' });
    // Bob reads his list, which binds the shares waiting for him: not this one.
    expect(await w.inbox()).toEqual([]);
    expect((await w.list()).map(plain)).toEqual([plain(nobody), plain(nobody)]);
    const same = await kit.call('PATCH', `${w.shares}/${bob.id}`, { permission: 'read' });
    expect(plain(await json(same))).toEqual(plain(nobody));

    // Once they share a conversation, Bob is someone they know, like for anyone.
    await w.meet();
    expect(await w.targets('bob@example.org')).toEqual([{ name: 'Bob B.', email: 'bob@example.org' }]);
    expect(await w.inbox()).toHaveLength(1);
    expect((await w.list())[0]).toMatchObject({ kind: 'user', name: 'Bob B.' });
  });

  it('opening a conversation alone does not make a member known: they open it or answer', async () => {
    const w = await external();
    await w.become('external');
    const id = await w.write();
    expect(await w.targets('bob@example.org')).toEqual([]);
    expect(await json(await w.share('bob@example.org'))).toMatchObject({ kind: 'email', name: null });
    await w.answer(id);
    expect(await w.targets('bob@example.org')).toEqual([{ name: 'Bob B.', email: 'bob@example.org' }]);
  });

  it('hides who accepted a share made while they were a member', async () => {
    const w = await external();
    await w.become('member');
    const { id } = await json(await w.share('bob@example.org'));
    await w.asBob('POST', `/api/calendar/shared-with-me/${id}`, { accept: true });
    expect((await w.list())[0]).toMatchObject({ kind: 'user', name: 'Bob B.', status: 'active' });
    await w.become('external');
    expect(plain((await w.list())[0])).toEqual({
      kind: 'email',
      name: null,
      permission: 'read',
      status: 'pending',
    });
    await w.meet();
    expect((await w.list())[0]).toMatchObject({ kind: 'user', name: 'Bob B.', status: 'active' });
  });
});
