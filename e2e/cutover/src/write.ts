// Step 1: the old backend writes real data through its API, as the frontend would.
import { createHash, randomUUID } from 'node:crypto';
import { appendMessages } from '@plimail/e2e-har/imap-seed';
import { freshTotpCode } from '@plimail/e2e-har/totp';
import { addressBook, basicAuth, carddav, expectOk, HttpClient, sleep } from './api.ts';
import type { CutoverConfig } from './config.ts';
import { messageIds, seedMessages, type World } from './world.ts';

const DAY = 86400_000;
const PIXEL = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

type Row = { id: string; message_id?: string | null };

/** Waits until the backend lists every message the run appended, and returns their row ids by Message-ID. */
export async function waitForMessages(
  http: HttpClient,
  accountId: string,
  wanted: string[],
  timeoutMs = 120_000,
  folder = 'INBOX',
): Promise<Map<string, string>> {
  const deadline = Date.now() + timeoutMs;
  let lastSync = 0;
  let seen = new Map<string, string>();
  while (Date.now() < deadline) {
    if (Date.now() - lastSync > 5_000) {
      await http.post('/api/mail/sync', { accountId });
      lastSync = Date.now();
    }
    const list = await http.get('/api/mail/messages', { query: { accountId, folder, limit: 200 } });
    if (list.status === 200) {
      const rows = ((list.body as { messages?: Row[] }).messages ?? []) as Row[];
      seen = new Map(rows.filter((r) => r.message_id).map((r) => [r.message_id as string, r.id]));
      if (wanted.every((id) => seen.has(id))) return seen;
    }
    await sleep(1_000);
  }
  const missing = wanted.filter((id) => !seen.has(id));
  throw new Error(`${folder}: still missing ${missing.join(', ')} after ${timeoutMs} ms`);
}

export async function writeLegacy(
  cfg: CutoverConfig,
  baseUrl: string,
  log: (s: string) => void,
): Promise<World> {
  const runId = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const http = new HttpClient(baseUrl);
  const admin = { username: `cutover-admin`, password: 'cutover-admin-password-1' };
  const user2 = { username: `cutover-user2`, password: 'cutover-user2-password-1' };
  const mailAddress = `${cfg.mailUser}@lab.test`;

  log('register the admin');
  const reg = expectOk('register', await http.post('/api/auth/register', admin));
  const adminId = String((reg.body as { user: { id: string } }).user.id);

  log('admin settings');
  const settings = {
    allow_private_hosts: true,
    allow_insecure_tls: true,
    allow_nonstandard_ports: true,
    auth_max_attempts: 100,
    auth_window_minutes: 1,
    mfa_device_trust: '7d',
    custom_css: `/* cutover ${runId} */`,
  };
  expectOk('admin settings', await http.patch('/api/admin/settings', settings));

  log('system email');
  const systemEmail = {
    host: cfg.mailHost,
    port: cfg.smtpPort,
    user: 'cutover-system',
    fromName: `Cutover ${runId}`,
    fromEmail: `system.${runId}@cutover.plimail.test`,
  };
  expectOk(
    'system email',
    await http.post('/api/admin/system-email', {
      ...systemEmail,
      tls: 'none',
      pass: `system-secret-${runId}`,
    }),
  );

  log('second user through an invite');
  const invite2 = expectOk(
    'invite user2',
    await http.post('/api/admin/invites', { email: `user2.${runId}@cutover.plimail.test` }),
  );
  const token2 = new URL((invite2.body as { inviteUrl: string }).inviteUrl).searchParams.get('invite') ?? '';
  const u2 = new HttpClient(baseUrl);
  const reg2 = expectOk(
    'register user2',
    await u2.post('/api/auth/register', { ...user2, inviteToken: token2 }),
  );
  const user2Id = String((reg2.body as { user: { id: string } }).user.id);
  const recoveryEmail = `recovery.${runId}@cutover.plimail.test`;
  expectOk(
    'recovery email',
    await u2.request('PATCH', '/api/auth/profile/recovery-email', { json: { email: recoveryEmail } }),
  );
  expectOk(
    'user2 password',
    await u2.post('/api/auth/password', {
      currentPassword: user2.password,
      newPassword: `${user2.password}-changed`,
    }),
  );
  user2.password = `${user2.password}-changed`;

  log('pending invite');
  const inviteEmail = `pending.${runId}@cutover.plimail.test`;
  const pending = expectOk('pending invite', await http.post('/api/admin/invites', { email: inviteEmail }));
  const inviteUrl = (pending.body as { inviteUrl: string }).inviteUrl;
  const inviteToken = new URL(inviteUrl).searchParams.get('invite') ?? '';

  log('preferences and profile');
  const preferences = {
    theme: 'selfhostr-light',
    pageSize: '75',
    threadedView: false,
    replyDefault: 'replyAll',
    language: 'fr',
  };
  expectOk('preferences', await http.patch('/api/auth/preferences', preferences));
  expectOk(
    'whitelist',
    await http.post('/api/auth/preferences/whitelist-add', { type: 'domain', value: 'cutover.plimail.test' }),
  );
  expectOk('profile', await http.patch('/api/auth/profile', { displayName: `Cutover Admin ${runId}` }));

  log('mailbox: append messages');
  await appendMessages({
    host: '127.0.0.1',
    port: cfg.imapPort,
    user: cfg.mailUser,
    password: cfg.mailPassword,
    empty: ['INBOX', 'Drafts', 'Sent', 'Snoozed'],
    messages: seedMessages(runId, mailAddress),
  });

  log('mail account');
  const account = { name: `Lab ${runId}`, senderName: `Cutover ${runId}` };
  const created = expectOk(
    'account',
    await http.post('/api/accounts', {
      name: account.name,
      sender_name: account.senderName,
      email_address: mailAddress,
      imap_host: cfg.imapServer.host,
      imap_port: cfg.imapServer.port,
      smtp_host: cfg.mailHost,
      smtp_port: cfg.smtpPort,
      smtp_tls: 'none',
      auth_user: cfg.mailUser,
      auth_pass: cfg.mailPassword,
    }),
  );
  const accountId = String((created.body as { id: string }).id);

  // Preferences in the shapes MailFlow keeps and the new backend reads otherwise: the G4 data step
  // (deploy/cutover/migrate-data.sh) converts them before the new backend starts (read.ts checks the result).
  log('preferences in MailFlow shapes');
  expectOk(
    'legacy preferences',
    await http.patch('/api/auth/preferences', {
      hiddenFolders: { [accountId]: ['Junk', 'Archive', 'Junk'] },
      aiActions: [
        { id: 'a1', label: 'Summary', prompt: 'Summarize this message' },
        { id: '', label: 'dropped', prompt: 'no id' },
      ],
    }),
  );
  expectOk(
    'legacy whitelist',
    await http.post('/api/auth/preferences/whitelist-add', { type: 'domain', value: '.Legacy.Plimail.test' }),
  );
  const convertedPreferences = {
    hiddenFolders: [`${accountId}:Junk`, `${accountId}:Archive`],
    aiActions: [{ id: 'a1', label: 'Summary', prompt: 'Summarize this message' }],
  };
  const aliasEmail = `alias.${runId}@lab.test`;
  const alias = expectOk(
    'alias',
    await http.post(`/api/accounts/${accountId}/aliases`, { name: `Alias ${runId}`, email: aliasEmail }),
  );

  log('signatures');
  const image = expectOk(
    'signature image',
    await http.request('POST', '/api/signature-images', { raw: { bytes: PIXEL, type: 'image/png' } }),
    [200, 201],
  );
  const imageId = String((image.body as { id: string }).id);
  // The upload is re-encoded: what counts is the bytes this backend serves back.
  const served = Buffer.from(
    await (
      await fetch(`${baseUrl}/api/signature-images/${imageId}`, {
        headers: { cookie: http.jar.header() ?? '' },
      })
    ).arrayBuffer(),
  );
  const sigs = [
    {
      name: `Work ${runId}`,
      html: `<p>-- <br>Cutover work ${runId}</p><p><img src="/api/signature-images/${imageId}" alt="logo"></p>`,
    },
    { name: `Short ${runId}`, html: `<p>Cheers, ${runId}</p>` },
  ];
  const signatures = [];
  for (const sig of sigs) {
    const answer = expectOk('signature', await http.post('/api/signatures', sig), [200, 201]);
    signatures.push({ id: String((answer.body as { id: string }).id), ...sig });
  }
  const defaultSignatureId = signatures[0]?.id ?? '';
  expectOk(
    'signature assignment',
    await http.request('PUT', '/api/signatures/assignment', {
      json: { accountId, signatureId: defaultSignatureId },
    }),
  );

  log('rules and block list');
  const ruleName = `Cutover ${runId}`;
  const rule = expectOk(
    'rule',
    await http.post('/api/rules', {
      name: ruleName,
      accountId,
      conditionLogic: 'AND',
      conditions: [{ field: 'subject', operator: 'contains', value: `no-match-${runId}` }],
      actions: [{ type: 'star' }],
      enabled: true,
      stopProcessing: false,
    }),
    [200, 201],
  );
  const blockedEmail = `blocked.${runId}@cutover.plimail.test`;
  const blocked = expectOk(
    'block list',
    await http.post('/api/block-list', { emailAddress: blockedEmail }),
    [200, 201],
  );

  log('contacts (API and CardDAV)');
  const contact = { displayName: `Contact ${runId}`, email: `contact.${runId}@cutover.plimail.test` };
  const c = expectOk(
    'contact',
    await http.post('/api/contacts', {
      displayName: contact.displayName,
      firstName: 'Contact',
      lastName: runId,
      emails: [{ value: contact.email, type: 'work' }],
      phones: [{ value: '+41 00 000 00 00', type: 'cell' }],
      organization: 'selfhostr',
      notes: 'written by the old backend',
    }),
    [200, 201],
  );
  // CardDAV is refused to an account with TOTP: the second user, who has none, syncs a card.
  const davAuth = basicAuth(user2.username, user2.password);
  const bookId = await addressBook(baseUrl, user2Id, davAuth).catch(async () => {
    // No book until the first write: one contact through the API makes it.
    expectOk(
      'user2 contact',
      await u2.post('/api/contacts', {
        displayName: `User2 ${runId}`,
        emails: [{ value: `u2c.${runId}@cutover.plimail.test`, type: 'home' }],
      }),
      [200, 201],
    );
    return addressBook(baseUrl, user2Id, davAuth);
  });
  const davUid = `dav-${runId}`;
  const fn = `Dav ${runId}`;
  const vcard = [
    'BEGIN:VCARD',
    'VERSION:3.0',
    `UID:${davUid}`,
    `FN:${fn}`,
    `N:${runId};Dav;;;`,
    `EMAIL;TYPE=INTERNET:dav.${runId}@cutover.plimail.test`,
    'END:VCARD',
    '',
  ].join('\r\n');
  const put = await carddav(baseUrl, 'PUT', `/carddav/${user2Id}/${bookId}/${davUid}.vcf`, davAuth, vcard);
  if (put.status !== 201 && put.status !== 204) throw new Error(`CardDAV PUT answered ${put.status}`);

  log('CalDAV account and event');
  // Radicale has no calendar for a fresh principal: make one, as a user would in another client.
  const mk = await fetch(`http://127.0.0.1:${cfg.caldavPort}/${mailAddress}/cutover-${runId}/`, {
    method: 'MKCALENDAR',
    headers: { authorization: basicAuth(mailAddress, cfg.mailPassword) },
  });
  if (mk.status !== 201) throw new Error(`MKCALENDAR answered ${mk.status}`);
  const calName = `Radicale ${runId}`;
  const cal = expectOk(
    'calendar account',
    await http.post('/api/calendar/accounts', {
      serverUrl: `http://${cfg.caldavServer.host}:${cfg.caldavServer.port}/`,
      username: mailAddress,
      password: cfg.mailPassword,
      name: calName,
      intervalMin: 60,
    }),
  );
  const calendarAccountId = String((cal.body as { id: string }).id);
  let calendarId = '';
  for (let i = 0; i < 30 && !calendarId; i++) {
    const list = await http.get('/api/calendar/calendars');
    calendarId =
      ((list.body as { id: string; accountId: string }[] | undefined) ?? []).find(
        (x) => x.accountId === calendarAccountId,
      )?.id ?? '';
    if (!calendarId) await sleep(1_000);
  }
  if (!calendarId) throw new Error('the CalDAV account has no calendar');
  const start = new Date(Date.now() + 2 * DAY);
  const summary = `Cutover event ${runId}`;
  const ev = expectOk(
    'event',
    await http.post('/api/calendar/events', {
      calendarId,
      summary,
      location: 'Lab',
      description: 'written by the old backend',
      start: start.toISOString(),
      end: new Date(start.getTime() + 3600_000).toISOString(),
      timezone: 'Europe/Zurich',
      reminderMinutes: 15,
    }),
    [200, 201],
  );
  const eventId = String(
    (ev.body as { id?: string; eventId?: string }).eventId ?? (ev.body as { id: string }).id,
  );

  log('messages: wait for the sync, then read, star, snooze');
  const ids = messageIds(runId);
  const rows = await waitForMessages(http, accountId, Object.values(ids));
  const rowOf = (mid: string) => rows.get(mid) ?? '';
  expectOk('read', await http.post('/api/mail/messages/bulk-read', { ids: [rowOf(ids.read)], read: true }));
  expectOk(
    'star',
    await http.request('PATCH', `/api/mail/messages/${rowOf(ids.starred)}/star`, { json: { starred: true } }),
  );
  const snoozeUntil = new Date(Date.now() + 5 * DAY).toISOString();
  expectOk(
    'snooze',
    await http.post(`/api/mail/messages/${rowOf(ids.snoozed)}/snooze`, { until: snoozeUntil }),
  );

  log('draft and scheduled send');
  const draftSubject = `[cutover ${runId}] draft`;
  const draft = expectOk(
    'draft',
    await http.post('/api/mail/draft', {
      accountId,
      to: `draft.${runId}@cutover.plimail.test`,
      subject: draftSubject,
      body: `<p>Draft of ${runId}</p>`,
      bodyIsHtml: true,
    }),
  );
  const scheduledSubject = `[cutover ${runId}] scheduled`;
  const scheduledText = `Scheduled body of ${runId}, sealed by the old backend.`;
  const scheduledTo = `scheduled.${runId}@cutover.plimail.test`;
  const sch = expectOk(
    'scheduled',
    await http.post('/api/mail/scheduled', {
      accountId,
      to: [scheduledTo],
      subject: scheduledSubject,
      body: `<p>${scheduledText}</p>`,
      bodyIsHtml: true,
      sendAt: new Date(Date.now() + 3 * DAY).toISOString(),
      timeZone: 'Europe/Zurich',
      clientKey: randomUUID(),
    }),
    [200, 201],
  );

  log('TOTP for the admin, then a trusted device');
  const setup = expectOk('totp setup', await http.get('/api/totp/setup'));
  const totp = {
    secret: (setup.body as { secret: string }).secret,
    lastCode: undefined as string | undefined,
  };
  totp.lastCode = await freshTotpCode(totp.secret);
  expectOk(
    'totp enable',
    await http.post('/api/totp/enable', { code: totp.lastCode, password: admin.password }),
  );
  const device = new HttpClient(baseUrl);
  const login = expectOk('login', await device.post('/api/auth/login', admin));
  if (!(login.body as { requiresTOTP?: boolean }).requiresTOTP) throw new Error('login did not ask for TOTP');
  await sleep(1_500);
  totp.lastCode = await freshTotpCode(totp.secret, totp.lastCode);
  expectOk(
    '2fa challenge',
    await device.post('/api/auth/2fa/challenge', { code: totp.lastCode, rememberDevice: true }),
  );
  const deviceCookie = /mf_td=([^;]+)/.exec(device.jar.header() ?? '')?.[1];
  if (!deviceCookie) throw new Error('no mf_td cookie after the second factor with rememberDevice');

  return {
    runId,
    legacyCookie: http.jar.header() ?? '',
    admin: { ...admin, id: adminId, totp, deviceCookie },
    user2: { ...user2, id: user2Id, recoveryEmail },
    preferences,
    convertedPreferences,
    settings,
    account: { id: accountId, email: mailAddress, ...account },
    alias: { id: String((alias.body as { id: string }).id), name: `Alias ${runId}`, email: aliasEmail },
    signatures,
    defaultSignatureId,
    signatureImage: { id: imageId, sha256: createHash('sha256').update(served).digest('hex') },
    rule: { id: String((rule.body as { id: string }).id), name: ruleName },
    blocked: { id: String((blocked.body as { id: string }).id), email: blockedEmail },
    contact: { id: String((c.body as { id: string }).id), ...contact },
    davCard: { uid: davUid, bookId, fn },
    calendarAccount: { id: calendarAccountId, name: calName },
    event: { id: eventId, summary },
    invite: { email: inviteEmail, token: inviteToken, url: inviteUrl },
    systemEmail,
    scheduled: {
      id: String((sch.body as { id: string }).id),
      subject: scheduledSubject,
      text: scheduledText,
      to: scheduledTo,
    },
    draft: { ...(draft.body as { uid: number | null; folder: string }), subject: draftSubject },
    messages: ids,
    snoozeUntil,
  };
}
