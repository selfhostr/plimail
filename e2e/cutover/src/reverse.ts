// Step 4: the rollback of G4. The new backend writes (passwords, TOTP, trusted devices, settings, invites,
// secrets, scheduled sends, sessions, invitation markers), then the old backend starts again on the same
// database and must read all of it.
import { randomUUID } from 'node:crypto';
import { freshTotpCode } from '@plimail/e2e-har/totp';
import {
  basicAuth,
  carddav,
  expectOk,
  HttpClient,
  mailpitMessage,
  mailpitSearch,
  short,
  signIn,
  sleep,
  type Totp,
  waitForMailpit,
} from './api.ts';
import type { CutoverConfig } from './config.ts';
import { withDb } from './db.ts';
import { adminClient, liveMessage } from './read.ts';
import type { Checks } from './report.ts';
import type { World } from './world.ts';

const DAY = 86400_000;

export type Rewritten = {
  user2Password: string;
  user2Totp: Totp;
  user2Device: string;
  recoveryEmail: string;
  preferences: Record<string, unknown>;
  settings: Record<string, unknown>;
  systemEmailFrom: string;
  invite: { email: string; token: string };
  signature: { id: string; name: string };
  contact: string;
  davCard: { uid: string; fn: string };
  rule: string;
  blocked: string;
  calendarRenamed: string;
  scheduled: { id: string; subject: string; text: string } | null;
  /** Rows the new backend wrote that the old one never writes itself. */
  sessions: number;
  inviteMarkers: { count: number; simulated: boolean };
  /** A password reset link the new backend mailed (through its system email) to user2's recovery address. */
  resetToken: string;
  /** user2's password once the old backend has reset it (the last check of step 4). */
  user2ResetPassword: string;
  /**
   * Sessions the new backend opened in step 4, kept for step 5: the old backend never ends them. Absent
   * when the run stopped before they existed.
   */
  newSessions?: { user2: HttpClient; admin: HttpClient };
  errors: string[];
};

/** The writes of the new backend. A write that fails is noted and the rest goes on. */
export async function writeNew(
  cfg: CutoverConfig,
  baseUrl: string,
  world: World,
  log: (s: string) => void,
): Promise<Rewritten> {
  const errors: string[] = [];
  const tryStep = async <T>(what: string, fn: () => Promise<T>, fallback: T): Promise<T> => {
    try {
      return await fn();
    } catch (error) {
      errors.push(`${what}: ${error instanceof Error ? error.message : String(error)}`);
      log(`  failed: ${what}`);
      return fallback;
    }
  };
  const r = world.runId;
  const admin = await adminClient(baseUrl, world);

  log('user2: password, recovery email, TOTP, trusted device');
  const u2 = new HttpClient(baseUrl);
  expectOk(
    'user2 login',
    await u2.post('/api/auth/login', { username: world.user2.username, password: world.user2.password }),
  );
  const user2Password = `${world.user2.password}-new`;
  await tryStep(
    'user2 password',
    async () => {
      expectOk(
        'password',
        await u2.post('/api/auth/password', {
          currentPassword: world.user2.password,
          newPassword: user2Password,
        }),
      );
    },
    undefined,
  );
  const recoveryEmail = `recovery-new.${r}@cutover.plimail.test`;
  await tryStep(
    'recovery email',
    async () => {
      const query = `to:${recoveryEmail} subject:"Confirm your Plimail recovery email"`;
      const before = new Set((await mailpitSearch(cfg.mailpitApi, query)).map((m) => m.ID));
      expectOk(
        'recovery',
        await u2.request('PATCH', '/api/auth/profile/recovery-email', { json: { email: recoveryEmail } }),
      );
      // Since #153 a new address only becomes active through the link mailed to it: open it as the user
      // would. A backend without the confirmation step has already saved it.
      const saved = expectOk('recovery read', await u2.get('/api/auth/profile/recovery-email'));
      if ((saved.body as { email?: string }).email === recoveryEmail) return;
      const deadline = Date.now() + 30_000;
      while (Date.now() < deadline) {
        const fresh = (await mailpitSearch(cfg.mailpitApi, query)).find((m) => !before.has(m.ID));
        if (fresh) {
          const message = await mailpitMessage(cfg.mailpitApi, fresh.ID);
          const token = /recovery-email\/confirm\?token=([0-9a-f]{64})/.exec(message.Text)?.[1];
          if (!token) throw new Error('no confirmation link in the mail');
          const confirm = await new HttpClient(baseUrl).request(
            'POST',
            `/recovery-email/confirm?token=${token}`,
          );
          expectOk('confirm', confirm);
          return;
        }
        await sleep(1_000);
      }
      throw new Error('no confirmation mail in Mailpit after 30 s');
    },
    undefined,
  );
  // CardDAV first: it is refused once TOTP is on.
  const davCard = { uid: `dav-new-${r}`, fn: `Dav new ${r}` };
  await tryStep(
    'CardDAV card',
    async () => {
      const auth = basicAuth(world.user2.username, user2Password);
      const vcard = [
        'BEGIN:VCARD',
        'VERSION:3.0',
        `UID:${davCard.uid}`,
        `FN:${davCard.fn}`,
        `N:${r};New;;;`,
        'END:VCARD',
        '',
      ].join('\r\n');
      const put = await carddav(
        baseUrl,
        'PUT',
        `/carddav/${world.user2.id}/${world.davCard.bookId}/${davCard.uid}.vcf`,
        auth,
        vcard,
      );
      if (put.status !== 201 && put.status !== 204)
        throw new Error(`PUT answered ${put.status}: ${put.text.slice(0, 100)}`);
    },
    undefined,
  );
  const user2Totp: Totp = { secret: '' };
  let user2Device = '';
  await tryStep(
    'user2 TOTP',
    async () => {
      const setup = expectOk('totp setup', await u2.get('/api/totp/setup'));
      user2Totp.secret = (setup.body as { secret: string }).secret;
      user2Totp.lastCode = await freshTotpCode(user2Totp.secret);
      expectOk(
        'totp enable',
        await u2.post('/api/totp/enable', { code: user2Totp.lastCode, password: user2Password }),
      );
      const device = new HttpClient(baseUrl);
      const result = await signIn(device, world.user2.username, user2Password, user2Totp, true);
      expectOk('2fa', result.second ?? result.response);
      user2Device = /mf_td=([^;]+)/.exec(device.jar.header() ?? '')?.[1] ?? '';
      if (!user2Device) throw new Error('no mf_td cookie');
    },
    undefined,
  );

  log('admin: preferences, settings, system email, invite');
  const preferences = { pageSize: '25', theme: 'system', threadedView: true };
  await tryStep(
    'preferences',
    async () => {
      expectOk('preferences', await admin.patch('/api/auth/preferences', preferences));
    },
    undefined,
  );
  const settings = { mfa_device_trust: 'permanent', custom_css: `/* new ${r} */`, auth_window_minutes: 2 };
  await tryStep(
    'settings',
    async () => {
      expectOk('settings', await admin.patch('/api/admin/settings', settings));
    },
    undefined,
  );
  const systemEmailFrom = `system-new.${r}@cutover.plimail.test`;
  await tryStep(
    'system email',
    async () => {
      expectOk(
        'system email',
        await admin.post('/api/admin/system-email', {
          host: cfg.mailHost,
          port: cfg.smtpPort,
          tls: 'none',
          user: 'cutover-system-new',
          pass: `system-secret-new-${r}`,
          fromName: `Cutover new ${r}`,
          fromEmail: systemEmailFrom,
        }),
      );
    },
    undefined,
  );
  const invite = { email: `pending-new.${r}@cutover.plimail.test`, token: '' };
  await tryStep(
    'invite',
    async () => {
      const answer = expectOk('invite', await admin.post('/api/admin/invites', { email: invite.email }));
      invite.token =
        new URL((answer.body as { inviteUrl: string }).inviteUrl).searchParams.get('invite') ?? '';
    },
    undefined,
  );

  log('admin: signature, contact, rule, block list, account and calendar secrets');
  const signature = { id: '', name: `New ${r}` };
  await tryStep(
    'signature',
    async () => {
      const answer = expectOk(
        'signature',
        await admin.post('/api/signatures', { name: signature.name, html: `<p>New ${r}</p>` }),
        [200, 201],
      );
      signature.id = String((answer.body as { id: string }).id);
      expectOk(
        'assign',
        await admin.request('PUT', '/api/signatures/assignment', {
          json: { accountId: world.account.id, signatureId: signature.id },
        }),
      );
    },
    undefined,
  );
  const contact = `contact-new.${r}@cutover.plimail.test`;
  await tryStep(
    'contact',
    async () => {
      expectOk(
        'contact',
        await admin.post('/api/contacts', {
          displayName: `New ${r}`,
          emails: [{ value: contact, type: 'work' }],
        }),
        [200, 201],
      );
    },
    undefined,
  );
  const rule = `New rule ${r}`;
  await tryStep(
    'rule',
    async () => {
      expectOk(
        'rule',
        await admin.post('/api/rules', {
          name: rule,
          accountId: world.account.id,
          conditionLogic: 'OR',
          conditions: [{ field: 'from', operator: 'contains', value: `nobody-${r}@cutover.plimail.test` }],
          actions: [{ type: 'markRead' }],
          enabled: true,
          stopProcessing: true,
        }),
        [200, 201],
      );
    },
    undefined,
  );
  const blocked = `blocked-new.${r}@cutover.plimail.test`;
  await tryStep(
    'block list',
    async () => {
      expectOk('block', await admin.post('/api/block-list', { emailAddress: blocked }), [200, 201]);
    },
    undefined,
  );
  await tryStep(
    'account password',
    async () => {
      // Saved again: encrypted by the new backend now.
      expectOk(
        'account',
        await admin.request('PUT', `/api/accounts/${world.account.id}`, {
          json: { auth_pass: cfg.mailPassword },
        }),
      );
    },
    undefined,
  );
  const calendarRenamed = `Radicale new ${r}`;
  await tryStep(
    'calendar password',
    async () => {
      expectOk(
        'calendar',
        await admin.request('PATCH', `/api/calendar/accounts/${world.calendarAccount.id}`, {
          json: { name: calendarRenamed, password: cfg.mailPassword },
        }),
      );
    },
    undefined,
  );

  log('scheduled send sealed by the new backend');
  const scheduled = await tryStep(
    'scheduled',
    async () => {
      const subject = `[cutover ${r}] scheduled by the new backend`;
      const text = `Scheduled body of ${r}, sealed by the new backend.`;
      const answer = expectOk(
        'scheduled',
        await admin.post('/api/mail/scheduled', {
          accountId: world.account.id,
          to: [`scheduled-new.${r}@cutover.plimail.test`],
          subject,
          body: `<p>${text}</p>`,
          bodyIsHtml: true,
          sendAt: new Date(Date.now() + 3 * DAY).toISOString(),
          clientKey: randomUUID(),
        }),
        [200, 201],
      );
      return { id: String((answer.body as { id: string }).id), subject, text };
    },
    null,
  );

  log('password reset link mailed by the new backend');
  const resetToken = await tryStep(
    'reset link',
    async () => {
      const query = `to:${recoveryEmail} subject:"Reset your Plimail password"`;
      const before = new Set((await mailpitSearch(cfg.mailpitApi, query)).map((m) => m.ID));
      expectOk(
        'forgot password',
        await new HttpClient(baseUrl).post('/api/auth/forgot-password', { email: recoveryEmail }),
      );
      const deadline = Date.now() + 30_000;
      while (Date.now() < deadline) {
        const fresh = (await mailpitSearch(cfg.mailpitApi, query)).find((m) => !before.has(m.ID));
        if (fresh) {
          const message = await mailpitMessage(cfg.mailpitApi, fresh.ID);
          const token = /reset_token=([0-9a-zA-Z_-]+)/.exec(`${message.Text}${message.HTML}`)?.[1];
          if (!token) throw new Error('no reset_token in the mail');
          return token;
        }
        await sleep(1_000);
      }
      throw new Error('no reset mail in Mailpit after 30 s');
    },
    '',
  );

  // Invitation markers (#105): rows `ical = ''`, no parts, meaning "read, not an invitation". When the
  // engine hook or the catch-up did not run here, one is written as markNotAnInvite does.
  const inviteMarkers = await withDb(cfg, async (db) => {
    const count = Number(
      (await db.query(`SELECT count(*) AS n FROM mail_invites WHERE ical = ''`)).rows[0]?.n ?? 0,
    );
    if (count > 0) return { count, simulated: false };
    const msg = await db.query<{ id: string; account_id: string }>(
      `SELECT id, account_id FROM messages WHERE account_id = $1 AND message_id = $2`,
      [world.account.id, world.messages.unread],
    );
    const row = msg.rows[0];
    if (!row) return { count: 0, simulated: true };
    await db.query(
      `INSERT INTO mail_invites (message_id, account_id, parts, ical, read_at) VALUES ($1, $2, '[]'::jsonb, '', now())
       ON CONFLICT (message_id) DO NOTHING`,
      [row.id, row.account_id],
    );
    return { count: 1, simulated: true };
  });
  const sessions = await withDb(cfg, async (db) =>
    Number((await db.query('SELECT count(*) AS n FROM sessions')).rows[0]?.n ?? 0),
  );

  return {
    user2Password,
    user2Totp,
    user2Device,
    recoveryEmail,
    preferences,
    settings,
    systemEmailFrom,
    invite,
    signature,
    contact,
    davCard,
    rule,
    blocked,
    calendarRenamed,
    scheduled,
    sessions,
    inviteMarkers,
    resetToken,
    user2ResetPassword: `${user2Password}-reset`,
    newSessions: { user2: u2, admin },
    errors,
  };
}

/** The old backend reads what the new one wrote. */
export async function readReverse(
  cfg: CutoverConfig,
  baseUrl: string,
  world: World,
  rw: Rewritten,
  checks: Checks,
): Promise<void> {
  for (const error of rw.errors)
    checks.add('new backend writes', error.split(':')[0] ?? error, 'fail', error);
  checks.add(
    'schema',
    `old backend starts on the database (sessions table: ${rw.sessions} rows left by the new backend)`,
    'pass',
  );
  let admin: HttpClient | undefined;
  await checks.run('auth', 'admin: password and TOTP (secret written by the old backend)', async () => {
    admin = await adminClient(baseUrl, world);
    return true;
  });
  if (!admin) return;
  const a = admin;

  await checks.run(
    'auth',
    'user2: password hashed by the new backend, TOTP secret encrypted by it',
    async () => {
      const client = new HttpClient(baseUrl);
      const result = await signIn(client, world.user2.username, rw.user2Password, rw.user2Totp);
      if (rw.user2Totp.secret && !result.usedTotp) return `TOTP not asked: ${short(result.response.body)}`;
      const answer = result.second ?? result.response;
      return answer.status === 200 && (answer.body as { user?: unknown }).user
        ? true
        : `${answer.status}: ${short(answer.body)}`;
    },
  );

  await checks.run('auth', 'trusted device made by the new backend', async () => {
    if (!rw.user2Device) return 'no device was made';
    const client = new HttpClient(baseUrl);
    client.jar.store([`mf_td=${rw.user2Device}`]);
    const login = await client.post('/api/auth/login', {
      username: world.user2.username,
      password: rw.user2Password,
    });
    return (login.body as { user?: unknown }).user ? true : `${login.status}: ${short(login.body)}`;
  });

  await checks.run('auth', 'recovery email changed by the new backend', async () => {
    const client = new HttpClient(baseUrl);
    const result = await signIn(client, world.user2.username, rw.user2Password, rw.user2Totp);
    expectOk('login', result.second ?? result.response);
    const got = expectOk('recovery', await client.get('/api/auth/profile/recovery-email'));
    return (got.body as { email?: string }).email === rw.recoveryEmail ? true : short(got.body);
  });

  await checks.run('preferences', 'preferences written by the new backend', async () => {
    const prefs = expectOk('preferences', await a.get('/api/auth/preferences')).body as Record<
      string,
      unknown
    >;
    const wrong = Object.entries(rw.preferences).filter(([k, v]) => String(prefs[k]) !== String(v));
    return wrong.length
      ? `differ: ${wrong.map(([k]) => `${k}=${JSON.stringify(prefs[k])}`).join(', ')}`
      : true;
  });

  await checks.run('admin', 'settings written by the new backend (and its default rows)', async () => {
    const got = (
      expectOk('settings', await a.get('/api/admin/settings')).body as { settings: Record<string, unknown> }
    ).settings;
    const wrong = Object.entries(rw.settings).filter(([k, v]) => String(got[k]) !== String(v));
    return wrong.length ? `differ: ${wrong.map(([k]) => `${k}=${JSON.stringify(got[k])}`).join(', ')}` : true;
  });

  await checks.run('system email', 'password encrypted by the new backend: SMTP test', async () => {
    const got = JSON.stringify(expectOk('system email', await a.get('/api/admin/system-email')).body);
    if (!got.includes(rw.systemEmailFrom)) return `not the new configuration: ${got.slice(0, 200)}`;
    const test = await a.post('/api/admin/system-email/test', {});
    return test.status === 200 ? true : `${test.status}: ${short(test.body)}`;
  });

  await checks.run(
    'admin',
    'invite made by the new backend: link validates, registration works',
    async () => {
      if (!rw.invite.token) return 'no token';
      const anon = new HttpClient(baseUrl);
      const valid = await anon.get(`/api/auth/invite/${rw.invite.token}`);
      if (valid.status !== 200) return `validate answered ${valid.status}: ${short(valid.body)}`;
      const reg = await anon.post('/api/auth/register', {
        username: `cutover-rev-${world.runId}`.slice(0, 60),
        password: 'cutover-rev-password-1',
        inviteToken: rw.invite.token,
      });
      return reg.status === 200 ? true : `register answered ${reg.status}: ${short(reg.body)}`;
    },
  );

  await checks.run('signatures', 'signature and assignment by the new backend', async () => {
    const list = JSON.stringify(expectOk('signatures', await a.get('/api/signatures')).body);
    if (!list.includes(rw.signature.name)) return 'not listed';
    const accounts = JSON.stringify(expectOk('accounts', await a.get('/api/accounts')).body);
    return accounts.includes(`New ${world.runId}`) ? true : 'not assigned';
  });

  await checks.run('contacts', 'contact (API) and card (CardDAV) by the new backend', async () => {
    const list = JSON.stringify(expectOk('contacts', await a.get('/api/contacts')).body);
    if (!list.includes(rw.contact)) return 'API contact missing';
    // user2 now has TOTP, so CardDAV is refused to it: its card is read through the API.
    const client = new HttpClient(baseUrl);
    const result = await signIn(client, world.user2.username, rw.user2Password, rw.user2Totp);
    expectOk('user2 login', result.second ?? result.response);
    const cards = JSON.stringify(expectOk('user2 contacts', await client.get('/api/contacts')).body);
    return cards.includes(rw.davCard.fn) ? true : 'CardDAV card missing';
  });

  await checks.run('rules', 'rule and block list entry by the new backend', async () => {
    const rules = JSON.stringify(expectOk('rules', await a.get('/api/rules')).body);
    const blocked = JSON.stringify(expectOk('block list', await a.get('/api/block-list')).body).toLowerCase();
    if (!rules.includes(rw.rule)) return 'rule missing';
    return blocked.includes(rw.blocked) ? true : 'block list entry missing';
  });

  await checks.run(
    'accounts',
    'IMAP password encrypted by the new backend: the old one connects',
    async () => {
      const answer = await a.post(`/api/accounts/${world.account.id}/reconnect`, undefined, {
        query: { wait: '1' },
      });
      if (answer.status !== 200) return `${answer.status}: ${short(answer.body)}`;
      await liveMessage(cfg, a, world, 'reverse');
      return true;
    },
  );

  await checks.run('calendar', 'CalDAV password encrypted by the new backend: sync', async () => {
    const sync = await a.post(`/api/calendar/accounts/${world.calendarAccount.id}/sync`, {});
    if (sync.status !== 200) return `${sync.status}: ${short(sync.body)}`;
    const list = JSON.stringify(expectOk('calendar', await a.get('/api/calendar/accounts')).body);
    return list.includes(rw.calendarRenamed) ? true : 'renamed account not listed';
  });

  await checks.run(
    'calendar',
    `invitation markers of the new backend (${rw.inviteMarkers.simulated ? 'simulated row' : 'rows written by it'})`,
    async () => {
      const list = await a.get('/api/calendar/invitations');
      return list.status === 200 ? true : `${list.status}: ${short(list.body)}`;
    },
  );

  await checks.run(
    'scheduled',
    'scheduled send sealed by the new backend: listed, opened, sent now',
    async () => {
      const s = rw.scheduled;
      if (!s) return 'none was made';
      const list = JSON.stringify(expectOk('scheduled', await a.get('/api/mail/scheduled')).body);
      if (!list.includes(s.subject)) return `not listed with its subject: ${list.slice(0, 200)}`;
      const one = JSON.stringify(expectOk('scheduled', await a.get(`/api/mail/scheduled/${s.id}`)).body);
      if (!one.includes(s.text)) return `content not readable: ${one.slice(0, 200)}`;
      expectOk('send now', await a.post(`/api/mail/scheduled/${s.id}/send-now`, { confirm: true }));
      const found = await waitForMailpit(cfg.mailpitApi, `subject:"${s.subject}"`, 90_000);
      const message = await mailpitMessage(cfg.mailpitApi, found.ID);
      return `${message.Text}${message.HTML}`.includes(s.text) ? true : 'sent without its content';
    },
  );

  // Last: it changes user2's password and ends its sessions.
  await checks.run('auth', 'password reset link mailed by the new backend works on the old one', async () => {
    if (!rw.resetToken) return 'no link was mailed';
    const anon = new HttpClient(baseUrl);
    const password = rw.user2ResetPassword;
    const reset = await anon.post('/api/auth/reset-password', { token: rw.resetToken, password });
    if (reset.status !== 200) return `reset answered ${reset.status}: ${short(reset.body)}`;
    const login = await new HttpClient(baseUrl).post('/api/auth/login', {
      username: world.user2.username,
      password,
    });
    return login.status === 200 ? true : `login with the new password answered ${login.status}`;
  });
}
