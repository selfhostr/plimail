// Step 3: a backend reads what the other one wrote. Every check goes through the public API, as the
// frontend would; a few also look at the database to say why something failed.
import { createHash } from 'node:crypto';
import { appendMessages } from '@plimail/e2e-har/imap-seed';
import {
  addressBook,
  basicAuth,
  carddav,
  expectOk,
  HttpClient,
  mailpitMessage,
  mailpitSearch,
  short,
  signIn,
  sleep,
  waitForMailpit,
} from './api.ts';
import type { CutoverConfig } from './config.ts';
import type { Checks } from './report.ts';
import type { World } from './world.ts';
import { waitForMessages } from './write.ts';

const DAY = 86400_000;

type Row = Record<string, unknown> & { id: string; message_id?: string | null };

export type ReadOptions = {
  /** Checks that change the data for good (send the scheduled message, use the invite). */
  consume: boolean;
  /** Re-checks done after a reverse cutover: the TOTP code of the first sign-in is gone by now. */
  label: string;
};

function same(a: unknown, b: unknown): boolean {
  if (typeof a === 'object' || typeof b === 'object') return JSON.stringify(a) === JSON.stringify(b);
  return String(a) === String(b);
}

/**
 * Appends a message to the mailbox now and waits until the backend lists it: only a live IMAP login with
 * the stored (decrypted) password can bring it.
 */
export async function liveMessage(
  cfg: CutoverConfig,
  http: HttpClient,
  world: World,
  label: string,
): Promise<void> {
  const mid = `<cutover-live-${label}.${world.runId}@lab.test>`;
  await appendMessages({
    host: '127.0.0.1',
    port: cfg.imapPort,
    user: cfg.mailUser,
    password: cfg.mailPassword,
    messages: [
      [
        'From: Cutover Sender <sender@lab.test>',
        `To: ${world.account.email}`,
        `Subject: [cutover ${world.runId}] live ${label}`,
        `Message-ID: ${mid}`,
        'Content-Type: text/plain; charset=utf-8',
        '',
        'Appended after the cutover.',
        '',
      ].join('\r\n'),
    ],
  });
  await waitForMessages(http, world.account.id, [mid], 90_000);
}

/** Signs the admin in with password and TOTP; returns the client or throws. */
export async function adminClient(baseUrl: string, world: World): Promise<HttpClient> {
  const http = new HttpClient(baseUrl);
  const result = await signIn(http, world.admin.username, world.admin.password, world.admin.totp);
  const answer = result.second ?? result.response;
  expectOk('admin sign-in', answer);
  if (!(answer.body as { user?: unknown }).user)
    throw new Error(`no user after sign-in: ${short(answer.body)}`);
  return http;
}

export async function readAll(
  cfg: CutoverConfig,
  baseUrl: string,
  world: World,
  checks: Checks,
  opts: ReadOptions,
): Promise<void> {
  const area = (name: string) => name;

  // Sessions of the other backend are not carried over (Redis on the old side, Postgres on the new).
  {
    const stale = new HttpClient(baseUrl);
    stale.jar.store(world.legacyCookie.split('; '));
    const me = await stale.get('/api/auth/me');
    checks.add(
      area('auth'),
      "the other backend's session is not reused",
      me.status === 401 ? 'expected' : 'fail',
      me.status === 401
        ? 'sign in again (sessions moved from Redis to Postgres)'
        : `GET /api/auth/me answered ${me.status}`,
    );
  }

  let http: HttpClient | undefined;
  await checks.run('auth', 'admin: same password, then TOTP (otplib code)', async () => {
    const client = new HttpClient(baseUrl);
    const result = await signIn(client, world.admin.username, world.admin.password, world.admin.totp);
    if (!result.usedTotp) return `TOTP not asked: ${result.response.status} ${short(result.response.body)}`;
    const second = result.second;
    if (second?.status !== 200) return `challenge answered ${second?.status}: ${short(second?.body)}`;
    const user = (second.body as { user?: { isAdmin?: boolean; username?: string } }).user;
    if (!user?.isAdmin) return `not an admin: ${short(second.body)}`;
    http = client;
    return true;
  });
  if (!http) {
    checks.add('auth', 'remaining checks', 'fail', 'admin cannot sign in: nothing else checked');
    return;
  }
  const admin = http;

  await checks.run('auth', 'trusted device (mf_td) skips the second factor', async () => {
    const client = new HttpClient(baseUrl);
    client.jar.store([`mf_td=${world.admin.deviceCookie}`]);
    const login = await client.post('/api/auth/login', {
      username: world.admin.username,
      password: world.admin.password,
    });
    const body = login.body as { user?: unknown; requiresTOTP?: boolean };
    if (login.status !== 200) return `login answered ${login.status}`;
    return body.user ? true : `second factor asked: ${short(body)}`;
  });

  await checks.run('auth', 'second user: changed password, not admin', async () => {
    const client = new HttpClient(baseUrl);
    const login = await client.post('/api/auth/login', {
      username: world.user2.username,
      password: world.user2.password,
    });
    const user = (login.body as { user?: { isAdmin?: boolean } }).user;
    if (login.status !== 200 || !user) return `login answered ${login.status}: ${short(login.body)}`;
    if (user.isAdmin) return 'user2 is admin';
    const rec = await client.get('/api/auth/profile/recovery-email');
    const email = (rec.body as { email?: string | null }).email;
    return email === world.user2.recoveryEmail ? true : `recovery email ${email}`;
  });

  await checks.run('auth', 'profile (display name)', async () => {
    const me = expectOk('me', await admin.get('/api/auth/me'));
    const text = JSON.stringify(me.body);
    return text.includes(`Cutover Admin ${world.runId}`) ? true : `me: ${short(me.body)}`;
  });

  await checks.run(
    'preferences',
    'stored preferences, whitelist, custom CSS, MailFlow shapes converted',
    async () => {
      const prefs = expectOk('preferences', await admin.get('/api/auth/preferences')).body as Record<
        string,
        unknown
      >;
      const wrong = Object.entries(world.preferences).filter(([k, v]) => !same(prefs[k], v));
      if (wrong.length) return `differ: ${wrong.map(([k]) => `${k}=${JSON.stringify(prefs[k])}`).join(', ')}`;
      const domains = (prefs.imageWhitelist as { domains?: string[] } | undefined)?.domains ?? [];
      if (!domains.includes('cutover.plimail.test'))
        return `imageWhitelist ${JSON.stringify(prefs.imageWhitelist)}`;
      // MailFlow's shapes, converted by the G4 data step (deploy/cutover/migrate-data.sh).
      const legacy = Object.entries(world.convertedPreferences).filter(([k, v]) => !same(prefs[k], v));
      if (legacy.length)
        return `not converted from MailFlow's shapes: ${legacy.map(([k]) => `${k}=${JSON.stringify(prefs[k])}`).join(', ')}`;
      if (!domains.includes('legacy.plimail.test') || domains.some((d) => /^[.@]|[A-Z]/.test(d)))
        return `imageWhitelist not normalized: ${JSON.stringify(prefs.imageWhitelist)}`;
      if (prefs.customCss !== world.settings.custom_css)
        return `customCss ${JSON.stringify(prefs.customCss)}`;
      return true;
    },
  );

  await checks.run('admin', 'settings as the admin left them', async () => {
    const got = (
      expectOk('settings', await admin.get('/api/admin/settings')).body as {
        settings: Record<string, unknown>;
      }
    ).settings;
    const wrong = Object.entries(world.settings).filter(([k, v]) => !same(got[k], v));
    if (got.registration_open !== false && got.registration_open !== 'false')
      wrong.push(['registration_open', got.registration_open]);
    return wrong.length ? `differ: ${wrong.map(([k]) => `${k}=${JSON.stringify(got[k])}`).join(', ')}` : true;
  });

  await checks.run('admin', 'users listed', async () => {
    const list = expectOk(
      'users',
      await admin.get('/api/admin/users', { query: { limit: '50', offset: '0' } }),
    );
    const text = JSON.stringify(list.body);
    return text.includes(world.admin.username) && text.includes(world.user2.username)
      ? true
      : short(list.body);
  });

  await checks.run('system email', 'configuration read back, password not shown', async () => {
    const got = expectOk('system email', await admin.get('/api/admin/system-email')).body as Record<
      string,
      unknown
    >;
    const text = JSON.stringify(got);
    if (text.includes(`system-secret-${world.runId}`)) return 'the password is returned in clear';
    for (const v of [world.systemEmail.host, world.systemEmail.fromEmail, world.systemEmail.user])
      if (!text.includes(String(v))) return `missing ${v}: ${short(got)}`;
    return true;
  });

  await checks.run('system email', 'SMTP test with the decrypted password (Mailpit)', async () => {
    const test = await admin.post('/api/admin/system-email/test', {});
    return test.status === 200 ? true : `${test.status}: ${short(test.body)}`;
  });

  await checks.run(
    'system email',
    'password reset mail sent through it to the recovery address',
    async () => {
      const before = (await mailpitSearch(cfg.mailpitApi, `to:${world.user2.recoveryEmail}`)).length;
      const anon = new HttpClient(baseUrl);
      expectOk(
        'forgot password',
        await anon.post('/api/auth/forgot-password', { email: world.user2.recoveryEmail }),
      );
      const deadline = Date.now() + 30_000;
      while (Date.now() < deadline) {
        const now = await mailpitSearch(cfg.mailpitApi, `to:${world.user2.recoveryEmail}`);
        if (now.length > before) return true;
        await sleep(1_000);
      }
      return 'no reset mail in Mailpit after 30 s';
    },
  );

  await checks.run('admin', 'pending invite listed', async () => {
    const list = expectOk('invites', await admin.get('/api/admin/invites'));
    return JSON.stringify(list.body).includes(world.invite.email) ? true : short(list.body);
  });

  await checks.run('admin', 'invite link of the other backend validates', async () => {
    const anon = new HttpClient(baseUrl);
    const answer = await anon.get(`/api/auth/invite/${world.invite.token}`);
    return answer.status === 200 ? true : `${answer.status}: ${short(answer.body)}`;
  });

  if (opts.consume) {
    await checks.run('admin', 'register with that invite', async () => {
      const anon = new HttpClient(baseUrl);
      const answer = await anon.post('/api/auth/register', {
        username: `cutover-invited-${world.runId}`.slice(0, 60),
        password: 'cutover-invited-password-1',
        inviteToken: world.invite.token,
      });
      return answer.status === 200 ? true : `${answer.status}: ${short(answer.body)}`;
    });
  }

  await checks.run('accounts', 'account listed with its settings', async () => {
    const list = expectOk('accounts', await admin.get('/api/accounts')).body as Row[];
    const acc = list.find((a) => a.id === world.account.id);
    if (!acc) return `not listed: ${short(list)}`;
    if (acc.email_address !== world.account.email || acc.name !== world.account.name) return short(acc);
    if (acc.auth_pass === cfg.mailPassword || acc.imap_pass === cfg.mailPassword)
      return 'the mail password is returned';
    return true;
  });

  await checks.run('accounts', 'signature assigned to the account', async () => {
    const list = expectOk('accounts', await admin.get('/api/accounts')).body as Row[];
    const acc = list.find((a) => a.id === world.account.id);
    return JSON.stringify(acc ?? {}).includes(`Cutover work ${world.runId}`)
      ? true
      : `account: ${short(acc)}`;
  });

  await checks.run('accounts', 'alias listed', async () => {
    const list = expectOk('aliases', await admin.get(`/api/accounts/${world.account.id}/aliases`));
    return JSON.stringify(list.body).includes(world.alias.email) ? true : short(list.body);
  });

  await checks.run('accounts', 'IMAP password decrypts: the account connects and syncs', async () => {
    const answer = await admin.post(`/api/accounts/${world.account.id}/reconnect`, undefined, {
      query: { wait: '1' },
    });
    if (answer.status !== 200) return `reconnect answered ${answer.status}: ${short(answer.body)}`;
    await liveMessage(cfg, admin, world, opts.label);
    return true;
  });

  await checks.run('signatures', 'library', async () => {
    const list = expectOk('signatures', await admin.get('/api/signatures')).body as Row[];
    const missing = world.signatures.filter((s) => !list.some((x) => x.id === s.id && x.name === s.name));
    return missing.length ? `missing ${missing.map((s) => s.name).join(', ')}: ${short(list)}` : true;
  });

  await checks.run('signatures', 'signature image', async () => {
    const answer = await fetch(`${baseUrl}/api/signature-images/${world.signatureImage.id}`, {
      headers: { cookie: admin.jar.header() ?? '' },
    });
    const bytes = Buffer.from(await answer.arrayBuffer());
    if (answer.status !== 200) return `answered ${answer.status}`;
    const sha = createHash('sha256').update(bytes).digest('hex');
    return sha === world.signatureImage.sha256
      ? true
      : `${bytes.length} bytes, not the ones the other backend served`;
  });

  await checks.run('rules', 'rule listed', async () => {
    const list = expectOk('rules', await admin.get('/api/rules'));
    return JSON.stringify(list.body).includes(world.rule.name) ? true : short(list.body);
  });

  await checks.run('rules', 'block list', async () => {
    const list = expectOk('block list', await admin.get('/api/block-list'));
    return JSON.stringify(list.body).toLowerCase().includes(world.blocked.email) ? true : short(list.body);
  });

  await checks.run('contacts', 'API: contact', async () => {
    const list = expectOk('contacts', await admin.get('/api/contacts'));
    const text = JSON.stringify(list.body);
    if (!text.includes(world.contact.email)) return `contact missing: ${short(list.body)}`;
    const one = await admin.get(`/api/contacts/${world.contact.id}`);
    return one.status === 200 ? true : `GET /api/contacts/:id answered ${one.status}`;
  });

  await checks.run('contacts', 'CardDAV refused to a TOTP user (403, as before)', async () => {
    const auth = basicAuth(world.admin.username, world.admin.password);
    const answer = await carddav(baseUrl, 'PROPFIND', `/carddav/${world.admin.id}/`, auth, undefined, {
      depth: '0',
    });
    return answer.status === 403 ? true : `answered ${answer.status}`;
  });

  await checks.run('contacts', 'CardDAV with the web password: book, card', async () => {
    const auth = basicAuth(world.user2.username, world.user2.password);
    const book = await addressBook(baseUrl, world.user2.id, auth);
    if (book !== world.davCard.bookId) return `book ${book}, ${world.davCard.bookId} written`;
    const card = await carddav(
      baseUrl,
      'GET',
      `/carddav/${world.user2.id}/${book}/${world.davCard.uid}.vcf`,
      auth,
    );
    if (card.status !== 200) return `GET card answered ${card.status}`;
    return card.text.includes(world.davCard.fn) ? true : card.text.slice(0, 200);
  });

  await checks.run('calendar', 'CalDAV account and event', async () => {
    const accounts = expectOk('calendar accounts', await admin.get('/api/calendar/accounts'));
    if (!JSON.stringify(accounts.body).includes(world.calendarAccount.name)) return short(accounts.body);
    const events = expectOk(
      'events',
      await admin.get('/api/calendar/events', {
        query: {
          from: new Date(Date.now() - DAY).toISOString(),
          to: new Date(Date.now() + 10 * DAY).toISOString(),
          tz: 'Europe/Zurich',
        },
      }),
    );
    return JSON.stringify(events.body).includes(world.event.summary)
      ? true
      : `event missing: ${short(events.body)}`;
  });

  await checks.run('calendar', 'CalDAV password decrypts: sync of the account', async () => {
    const sync = await admin.post(`/api/calendar/accounts/${world.calendarAccount.id}/sync`, {});
    if (sync.status !== 200) return `${sync.status}: ${short(sync.body)}`;
    const accounts = expectOk('calendar accounts', await admin.get('/api/calendar/accounts')).body as Row[];
    const acc = accounts.find((a) => a.id === world.calendarAccount.id);
    const error = acc?.last_error ?? acc?.lastError ?? acc?.error;
    return error ? `last error: ${String(error)}` : true;
  });

  await checks.run('mail', 'draft', async () => {
    const list = expectOk(
      'drafts',
      await admin.get('/api/mail/messages', {
        query: { accountId: world.account.id, folder: world.draft.folder, limit: 50 },
      }),
    );
    return JSON.stringify(list.body).includes(world.draft.subject) ? true : short(list.body);
  });

  await checks.run('mail', 'read, starred, unread flags', async () => {
    const rows = await waitForMessages(
      admin,
      world.account.id,
      [world.messages.read, world.messages.starred, world.messages.unread],
      60_000,
    );
    const list = expectOk(
      'inbox',
      await admin.get('/api/mail/messages', {
        query: { accountId: world.account.id, folder: 'INBOX', limit: 200 },
      }),
    );
    const byMid = new Map(((list.body as { messages: Row[] }).messages ?? []).map((m) => [m.message_id, m]));
    const r = byMid.get(world.messages.read);
    const s = byMid.get(world.messages.starred);
    const u = byMid.get(world.messages.unread);
    const problems = [];
    if (r?.is_read !== true) problems.push(`read: is_read=${r?.is_read}`);
    if (s?.is_starred !== true) problems.push(`starred: is_starred=${s?.is_starred}`);
    if (u?.is_read !== false) problems.push(`unread: is_read=${u?.is_read}`);
    if (rows.has(world.messages.snoozed)) problems.push('snoozed message back in INBOX');
    return problems.length ? problems.join(', ') : true;
  });

  await checks.run('mail', 'snoozed message in the Snoozed view, same wake-up time', async () => {
    const list = expectOk(
      'snoozed',
      await admin.get('/api/mail/messages', { query: { folder: 'Snoozed', limit: 50 } }),
    );
    const row = ((list.body as { messages: Row[] }).messages ?? []).find(
      (m) => m.message_id === world.messages.snoozed,
    );
    if (!row) return `not listed: ${short(list.body)}`;
    const until = Date.parse(String(row.snooze_until));
    return Math.abs(until - Date.parse(world.snoozeUntil)) < 1_000
      ? true
      : `snooze_until ${String(row.snooze_until)}`;
  });

  await checks.run('scheduled', 'listed with its subject (summary decrypts)', async () => {
    const list = expectOk('scheduled', await admin.get('/api/mail/scheduled'));
    const text = JSON.stringify(list.body);
    return text.includes(world.scheduled.id) && text.includes(world.scheduled.subject)
      ? true
      : short(list.body);
  });

  await checks.run('scheduled', 'content decrypts (payload)', async () => {
    const one = expectOk('scheduled', await admin.get(`/api/mail/scheduled/${world.scheduled.id}`));
    return JSON.stringify(one.body).includes(world.scheduled.text) ? true : short(one.body);
  });

  if (opts.consume) {
    await checks.run('scheduled', '"send now": goes out to Mailpit with the content written', async () => {
      const now = await admin.post(`/api/mail/scheduled/${world.scheduled.id}/send-now`, { confirm: true });
      if (now.status !== 200) return `send-now answered ${now.status}: ${short(now.body)}`;
      const found = await waitForMailpit(cfg.mailpitApi, `subject:"${world.scheduled.subject}"`, 90_000);
      const message = await mailpitMessage(cfg.mailpitApi, found.ID);
      if (!`${message.Text}${message.HTML}`.includes(world.scheduled.text))
        return `content: ${message.Text.slice(0, 200)}`;
      if (!(found.To ?? []).some((t) => t.Address === world.scheduled.to))
        return `to: ${JSON.stringify(found.To)}`;
      return true;
    });
  }
}
