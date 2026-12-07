// dav.discover and the creation paths that follow it: the probe is a double (its network rules are tested in
// davDiscovery/discover.test.ts), the database is PGlite, the CalDAV and CardDAV servers are fakes.
import { encrypt } from '@plimail/core';
import { afterEach, describe, expect, it } from 'vitest';
import { fakeRemoteDav } from '../addressBooks/fakeRemoteDav.ts';
import { backgroundIdle } from '../background.ts';
import { createKit, type Kit } from '../calendar/testKit.ts';
import type { DavDiscovery, DavDiscoveryInput } from '../davDiscovery/discover.ts';
import { CONFIRMATION_FAILURES_PER_DAY, CONFIRMATIONS_PER_MINUTE } from '../davDiscovery/mailPassword.ts';
import { FoundOrigins } from '../davDiscovery/services.ts';
import { addressBookRuntime } from './addressBooks.ts';
import { DISCOVERIES_PER_MINUTE } from './davDiscovery.ts';

let kit: Kit;
let open = false;
afterEach(async () => {
  if (!open) return;
  open = false;
  await addressBookRuntime(kit.deps).idle();
  await kit.pg.close();
});

const json = async (res: Response) => (await res.json()) as Record<string, unknown> & { code?: string };

const FOUND: DavDiscovery = {
  caldav: {
    serverUrl: 'https://dav.example.org/dav/',
    homeUrl: 'https://dav.example.org/dav/ann/',
    source: 'well-known',
    provider: null,
  },
  carddav: {
    serverUrl: 'https://dav.example.org/dav/',
    homeUrl: 'https://dav.example.org/dav/ann/',
    source: 'well-known',
    provider: null,
  },
  suggestions: [],
  authFailed: false,
};

async function setup(result: DavDiscovery = FOUND) {
  kit = await createKit();
  open = true;
  const inputs: DavDiscoveryInput[] = [];
  kit.deps.davDiscovery = {
    discover: async (input) => {
      inputs.push(input);
      return result;
    },
    found: new FoundOrigins(),
  };
  const remote = fakeRemoteDav('https://dav.example.org');
  kit.deps.remoteDav = remote.clients;
  // The mail hosts are elsewhere: only the discovery can vouch for dav.example.org.
  const mail = async (over: Record<string, unknown> = {}) =>
    (
      await kit.pg.db
        .insertInto('email_accounts')
        .values({
          user_id: kit.userId,
          name: 'Ann',
          email_address: 'ann@example.org',
          imap_host: 'imap.mailhost.net',
          smtp_host: 'smtp.mailhost.net',
          auth_user: 'ann',
          auth_pass: encrypt('mailpw', kit.deps.calendar.encryptionKey) as string,
          ...over,
        })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
  return { inputs, remote, mail };
}

describe('dav.discover', () => {
  it('probes with the stored credentials and answers without the homes', async () => {
    const { inputs, mail } = await setup();
    const id = await mail();
    const res = await kit.call('POST', '/api/dav-discovery', { accountId: id });
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({
      caldav: { serverUrl: 'https://dav.example.org/dav/', source: 'well-known', provider: null },
      carddav: { serverUrl: 'https://dav.example.org/dav/', source: 'well-known', provider: null },
      suggestions: [],
      authFailed: false,
    });
    expect(inputs).toEqual([
      {
        email: 'ann@example.org',
        imapHost: 'imap.mailhost.net',
        smtpHost: 'smtp.mailhost.net',
        username: 'ann',
        password: 'mailpw',
      },
    ]);
  });

  it('does not take typed credentials', async () => {
    const { inputs } = await setup();
    const res = await kit.call('POST', '/api/dav-discovery', {
      email: 'bob@example.net',
      username: 'bob',
      password: 'pw',
      host: 'imap.example.net',
    });
    expect(res.status).toBe(400);
    expect(inputs).toEqual([]);
  });

  it('refuses incomplete bodies, foreign or malformed ids and accounts without a password', async () => {
    const { inputs, mail } = await setup();
    const oauth = await mail({ email_address: 'o@example.org', oauth_provider: 'google' });
    const other = await kit.pg.db
      .insertInto('users')
      .values({ username: 'bob' })
      .returning('id')
      .executeTakeFirstOrThrow();
    const bobs = await mail({ user_id: other.id });
    const cases: [unknown, number][] = [
      [{}, 400],
      [{ email: 'ann@example.org', username: 'ann' }, 400],
      [{ email: 'nope', username: 'ann', password: 'x' }, 400],
      [{ accountId: 'nope' }, 404],
      [{ accountId: bobs }, 404],
      [{ accountId: oauth }, 400],
      [{ accountId: bobs, password: 'x' }, 404],
    ];
    for (const [body, status] of cases) {
      expect((await kit.call('POST', '/api/dav-discovery', body)).status, JSON.stringify(body)).toBe(status);
    }
    expect(inputs).toEqual([]);
  });

  it('is rate limited per user', async () => {
    const { mail } = await setup();
    const id = await mail();
    for (let i = 0; i < DISCOVERIES_PER_MINUTE; i++) {
      expect((await kit.call('POST', '/api/dav-discovery', { accountId: id })).status).toBe(200);
    }
    const res = await kit.call('POST', '/api/dav-discovery', { accountId: id });
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBeTruthy();
  });

  it('counts the limit before reading the account', async () => {
    const { inputs, mail } = await setup();
    const id = await mail();
    const nobody = '5b0b8f0e-1111-4222-8333-444455556666';
    for (let i = 0; i < DISCOVERIES_PER_MINUTE; i++) {
      expect((await kit.call('POST', '/api/dav-discovery', { accountId: nobody })).status).toBe(404);
    }
    expect((await kit.call('POST', '/api/dav-discovery', { accountId: id })).status).toBe(429);
    expect(inputs).toEqual([]);
  });

  it('remembers a suggested SRV target so the user can create it', async () => {
    const { mail } = await setup({
      caldav: null,
      carddav: null,
      suggestions: [{ kind: 'caldav', serverUrl: 'https://dav.hoster.net/dav/', host: 'dav.hoster.net' }],
      authFailed: false,
    });
    const id = await mail();
    const res = await kit.call('POST', '/api/dav-discovery', { accountId: id });
    expect((await json(res)).suggestions).toEqual([
      { kind: 'caldav', serverUrl: 'https://dav.hoster.net/dav/', host: 'dav.hoster.net' },
    ]);
    expect(kit.deps.davDiscovery?.found.status(kit.userId, id, 'https://dav.hoster.net/dav/')).toBe(
      'suggested',
    );
    expect(kit.deps.davDiscovery?.found.confirmed(kit.userId, id, 'https://dav.hoster.net/dav/')).toBe(false);
  });
});

describe('creating the accounts after a discovery', () => {
  it('sends the mail password to a discovered calendar server, and only after the discovery', async () => {
    const { mail } = await setup();
    kit.dav.addCalendar('Work');
    const id = await mail();
    const body = { serverUrl: 'https://dav.example.org/dav/', mailAccountId: id };
    // Before: the host is not one the mail password may go to.
    const before = await kit.call('POST', '/api/calendar/accounts', body);
    expect((await json(before)).code).toBe('mail_password_host');
    expect(kit.deps.calendar.seen).toHaveLength(0);
    await kit.call('POST', '/api/dav-discovery', { accountId: id });
    const after = await kit.call('POST', '/api/calendar/accounts', body);
    expect(after.status).toBe(200);
    expect(kit.deps.calendar.seen.every((r) => r.url.startsWith('https://dav.example.org/'))).toBe(true);
  });

  it('honours the discovered URL in calendar.addAccountFromMail', async () => {
    const { mail } = await setup();
    kit.dav.addCalendar('Work');
    const id = await mail();
    await kit.call('POST', '/api/dav-discovery', { accountId: id });
    const res = await kit.call('POST', '/api/calendar/accounts/from-mail', {
      accountId: id,
      serverUrl: 'https://dav.example.org/dav/',
    });
    expect(res.status).toBe(200);
    expect(await json(res)).toMatchObject({ serverUrl: 'https://dav.example.org/dav/', username: 'ann' });
  });

  it('does not vouch for a URL the discovery did not find, nor for another user or account', async () => {
    const { mail } = await setup({ ...FOUND, carddav: null });
    const id = await mail();
    const second = await mail({ email_address: 'ann2@example.org' });
    await kit.call('POST', '/api/dav-discovery', { accountId: id });
    expect(kit.deps.davDiscovery?.found.confirmed(kit.userId, id, 'https://dav.example.org/x')).toBe(true);
    expect(kit.deps.davDiscovery?.found.confirmed(kit.userId, second, 'https://dav.example.org/x')).toBe(
      false,
    );
    expect(kit.deps.davDiscovery?.found.confirmed('someone-else', id, 'https://dav.example.org/x')).toBe(
      false,
    );
    expect(kit.deps.davDiscovery?.found.confirmed(kit.userId, id, 'http://dav.example.org/x')).toBe(false);
    expect(kit.deps.davDiscovery?.found.confirmed(kit.userId, id, 'https://dav.example.org:8443/x')).toBe(
      false,
    );
  });

  it('adds an address book with the mail account password', async () => {
    const { mail, remote } = await setup();
    remote.addBook('Friends');
    const id = await mail();
    const body = { serverUrl: 'https://dav.example.org/dav/', mailAccountId: id };
    const before = await kit.call('POST', '/api/address-books/accounts', body);
    expect(before.status).toBe(400);
    expect((await json(before)).code).toBe('mail_password_host');
    expect(remote.calls).toHaveLength(0);
    await kit.call('POST', '/api/dav-discovery', { accountId: id });
    const res = await kit.call('POST', '/api/address-books/accounts', body);
    expect(res.status).toBe(200);
    expect(await json(res)).toMatchObject({ username: 'ann' });
    expect(remote.calls.every((c) => c.url.startsWith('https://dav.example.org/'))).toBe(true);
  });

  it('refuses a password with a mail account, and a foreign mail account', async () => {
    const { mail } = await setup();
    const id = await mail();
    const both = await kit.call('POST', '/api/address-books/accounts', {
      serverUrl: 'https://imap.mailhost.net/',
      mailAccountId: id,
      password: 'x',
    });
    expect((await json(both)).error).toBe('Send either a password or a mail account, not both');
    const none = await kit.call('POST', '/api/address-books/accounts', {
      serverUrl: 'https://imap.mailhost.net/',
      mailAccountId: '5b0b8f0e-1111-4222-8333-444455556666',
    });
    expect(none.status).toBe(404);
  });
});

describe('an SRV target outside the domain needs the mail password typed again', () => {
  const SUGGESTED: DavDiscovery = {
    caldav: null,
    carddav: null,
    suggestions: [
      { kind: 'caldav', serverUrl: 'https://dav.example.org/dav/', host: 'dav.example.org' },
      { kind: 'carddav', serverUrl: 'https://dav.example.org/dav/', host: 'dav.example.org' },
    ],
    authFailed: false,
  };

  it('for a calendar from a suggestion: refused without it or with a wrong one, nothing sent', async () => {
    const { mail } = await setup(SUGGESTED);
    kit.dav.addCalendar('Work');
    const id = await mail();
    await kit.call('POST', '/api/dav-discovery', { accountId: id });
    const body = { accountId: id, serverUrl: 'https://dav.example.org/dav/' };
    const none = await kit.call('POST', '/api/calendar/accounts/from-mail', body);
    expect(none.status).toBe(400);
    expect((await json(none)).code).toBe('mail_password_confirm');
    const wrong = await kit.call('POST', '/api/calendar/accounts/from-mail', {
      ...body,
      confirmPassword: 'nope',
    });
    expect((await json(wrong)).code).toBe('mail_password_confirm');
    expect(kit.deps.calendar.seen).toHaveLength(0);
    const ok = await kit.call('POST', '/api/calendar/accounts/from-mail', {
      ...body,
      confirmPassword: 'mailpw',
    });
    expect(ok.status).toBe(200);
    expect(await json(ok)).toMatchObject({ serverUrl: 'https://dav.example.org/dav/' });
    // The typed password is never what is sent: the server gets the stored one, through its own challenge.
    expect(kit.deps.calendar.seen.every((r) => r.url.startsWith('https://dav.example.org/'))).toBe(true);
  });

  it('for an address book from a suggestion', async () => {
    const { mail, remote } = await setup(SUGGESTED);
    remote.addBook('Friends');
    const id = await mail();
    await kit.call('POST', '/api/dav-discovery', { accountId: id });
    const body = { serverUrl: 'https://dav.example.org/dav/', mailAccountId: id };
    const none = await kit.call('POST', '/api/address-books/accounts', body);
    expect((await json(none)).code).toBe('mail_password_confirm');
    expect(remote.calls).toHaveLength(0);
    const ok = await kit.call('POST', '/api/address-books/accounts', { ...body, confirmPassword: 'mailpw' });
    expect(ok.status).toBe(200);
  });

  it('limits the guesses', async () => {
    const { mail } = await setup(SUGGESTED);
    const id = await mail();
    await kit.call('POST', '/api/dav-discovery', { accountId: id });
    const body = { accountId: id, serverUrl: 'https://dav.example.org/dav/', confirmPassword: 'guess' };
    for (let i = 0; i < CONFIRMATIONS_PER_MINUTE; i++) {
      expect((await kit.call('POST', '/api/calendar/accounts/from-mail', body)).status).toBe(400);
    }
    const res = await kit.call('POST', '/api/calendar/accounts/from-mail', {
      ...body,
      confirmPassword: 'mailpw',
    });
    expect(res.status).toBe(429);
    expect(kit.deps.calendar.seen).toHaveLength(0);
  });

  it('logs a wrong confirmation, and stops guesses after a day of them', async () => {
    const { mail } = await setup(SUGGESTED);
    const id = await mail();
    await kit.call('POST', '/api/dav-discovery', { accountId: id });
    const body = { accountId: id, serverUrl: 'https://dav.example.org/dav/', confirmPassword: 'guess' };
    expect((await kit.call('POST', '/api/calendar/accounts/from-mail', body)).status).toBe(400);
    await backgroundIdle();
    const logged = await kit.pg.db
      .selectFrom('auth_events')
      .select('success')
      .where('event_type', '=', 'mail_password_confirm_failed')
      .execute();
    expect(logged).toEqual([{ success: false }]);
    const limiter = kit.deps.mailAccounts.rateLimiter;
    for (let i = 0; i < CONFIRMATION_FAILURES_PER_DAY; i++) {
      limiter.consume(`mail-password-confirm-day:${kit.userId}`, CONFIRMATION_FAILURES_PER_DAY, 86_400_000);
    }
    const res = await kit.call('POST', '/api/calendar/accounts/from-mail', {
      ...body,
      confirmPassword: 'mailpw',
    });
    expect(res.status).toBe(429);
    expect(kit.deps.calendar.seen).toHaveLength(0);
  });

  it('for the CalDAV URL autodiscovery read from SRV, only outside the mail domain', async () => {
    const { mail } = await setup();
    kit.dav.addCalendar('Work');
    kit.deps.calendar.caldavUrlFor = async () => ({ url: 'https://dav.example.org/dav/', fromSrv: true });
    const outside = await mail({ email_address: 'ann@elsewhere.net' });
    const body = (accountId: string) => ({
      serverUrl: 'https://dav.example.org/dav/',
      mailAccountId: accountId,
    });
    const refused = await kit.call('POST', '/api/calendar/accounts', body(outside));
    expect((await json(refused)).code).toBe('mail_password_confirm');
    expect(kit.deps.calendar.seen).toHaveLength(0);
    const confirmed = await kit.call('POST', '/api/calendar/accounts', {
      ...body(outside),
      confirmPassword: 'mailpw',
    });
    expect(confirmed.status).toBe(200);
    const inside = await mail({ email_address: 'ann2@example.org' });
    expect((await kit.call('POST', '/api/calendar/accounts', body(inside))).status).toBe(200);
  });
});

describe('FoundOrigins', () => {
  it('forgets after its time', () => {
    let now = 0;
    const f = new FoundOrigins(() => now);
    f.remember('u', 'a', FOUND);
    expect(f.confirmed('u', 'a', 'https://dav.example.org/dav/')).toBe(true);
    now += 16 * 60_000;
    expect(f.confirmed('u', 'a', 'https://dav.example.org/dav/')).toBe(false);
  });

  it('forgets an account whose new discovery found nothing', () => {
    const f = new FoundOrigins();
    f.remember('u', 'a', FOUND);
    f.remember('u', 'a', { caldav: null, carddav: null, suggestions: [], authFailed: true });
    expect(f.confirmed('u', 'a', 'https://dav.example.org/dav/')).toBe(false);
  });
});
