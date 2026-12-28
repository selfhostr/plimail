import { totpCode } from '@plimail/e2e-har/totp';
import type { HttpClient } from '../http.ts';
import { asInvited, INVITED_PASSWORD, invitedUser, secondSession, stored } from './helpers.ts';
import { type Ctx, defineFixtures } from './types.ts';

const PIN = '4815';
const NO_ID = '00000000-0000-4000-8000-000000000000';
const PIXEL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const pushEndpoint = (ctx: Ctx) => `https://push.invalid/contract/${ctx.runId}`;
const totpUser = async (ctx: Ctx) => (await invitedUser(ctx, 'totp')).client;
/** Another user (the limits above), who really turns two-factor on. */
const totpOwner = async (ctx: Ctx) => (await invitedUser(ctx, 'totpon')).client;
/** The secret of a set-up in progress in this session, asked once: the case after it types its code. */
async function pendingSecret(ctx: Ctx, key: string, client: HttpClient): Promise<string> {
  if (!ctx.store.has(key)) {
    const res = await client.get('/api/totp/setup');
    if (res.status !== 200) throw new Error(`totp.setup answered ${res.status}`);
    ctx.store.set(key, (res.body as { secret: string }).secret);
  }
  return stored<string>(ctx, key);
}
const ownerCode = async (ctx: Ctx) => totpCode(await pendingSecret(ctx, 'totp:first', await totpOwner(ctx)));
/** A second session of that user, with a set-up of its own begun before the first one is finished. */
async function totpOtherSession(ctx: Ctx): Promise<HttpClient> {
  const known = ctx.store.get('totp:other') as HttpClient | undefined;
  if (known) return known;
  const { username, password } = await invitedUser(ctx, 'totpon');
  const client = ctx.anonymous();
  const res = await client.post('/api/auth/login', { username, password });
  if (res.status !== 200) throw new Error(`second session of the two-factor user answered ${res.status}`);
  await pendingSecret(ctx, 'totp:second', client);
  ctx.store.set('totp:other', client);
  return client;
}
const NEW_TOTP = 'the old backend turns two-factor on without the password, and over one that is on';
const credentials = (ctx: Ctx) => ({ username: ctx.admin.username, password: ctx.admin.password });
/** A user who asks for their own deletion; it is cancelled at once (the real one would come after 7 days). */
const deletionUser = async (ctx: Ctx) => (await invitedUser(ctx, 'deletion')).client;
const NEW_ROUTE = 'new route: the old backend has none';

/**
 * Fixtures of the auth, totp, passkeys and oidc routes, by route id. See e2e/README.md.
 * Lock and unlock use a second session, so the main one never gets locked. The 2FA steps of
 * sign-in are called without a pending sign-in: they check the documented refusals.
 */
export default defineFixtures({
  'auth.register': {
    name: 'closed after the first user',
    anonymous: true,
    body: { username: 'someone-else', password: 'someone-else-password' },
    expectStatus: 403,
  },
  'auth.login': [
    { name: 'ok', anonymous: true, body: credentials },
    {
      name: 'wrong password',
      anonymous: true,
      body: (ctx) => ({ username: ctx.admin.username, password: 'not-the-password' }),
      expectStatus: 401,
    },
  ],
  'auth.totpChallenge': {
    name: 'nothing pending',
    anonymous: true,
    body: { code: '000000' },
    expectStatus: 400,
  },
  'auth.sendEmailOtp': { name: 'nothing pending', anonymous: true, expectStatus: 400 },
  'auth.verifyEmailOtp': {
    name: 'nothing pending',
    anonymous: true,
    body: { code: '000000' },
    expectStatus: 400,
  },
  'auth.enrollmentSetup': { name: 'nothing pending', anonymous: true, expectStatus: 400 },
  'auth.enrollmentEnable': {
    name: 'nothing pending',
    anonymous: true,
    body: { code: '000000' },
    expectStatus: 400,
  },
  'auth.lock': {
    client: secondSession,
    before: async (ctx) => {
      const pin = await ctx.http.post('/api/auth/lock-pin', { pin: PIN });
      if (pin.status !== 200) throw new Error(`setting the lock PIN answered ${pin.status}`);
    },
  },
  'auth.unlock': [
    { name: 'wrong pin', client: secondSession, body: { pin: '0000' }, expectStatus: 401 },
    { name: 'ok', client: secondSession, body: { pin: PIN } },
  ],
  'auth.setLockPin': { body: { pin: PIN, currentPin: PIN } },
  'auth.removeLockPin': { body: { currentPin: PIN } },
  'auth.updateProfile': { body: { displayName: 'Contract Admin' } },
  'auth.uploadAvatar': { body: { avatar: PIXEL } },
  'auth.deleteAvatar': {},
  'auth.validateInvite': {
    name: 'unknown',
    anonymous: true,
    params: { token: 'no-such-invite' },
    expectStatus: 404,
  },
  'auth.patchPreferences': [
    { name: 'ok', body: { pageSize: '50' } },
    { name: 'not a boolean', body: { undoSend: 'yes' }, expectStatus: 400 },
    {
      name: 'new keys',
      body: {
        remoteImages: 'ask',
        undoSendDelay: 10,
        weekStart: 'monday',
        calendarTimezone: 'Europe/Zurich',
      },
      legacySkip: 'new keys (#49): the old backend ignores them',
    },
    {
      name: 'bad remoteImages',
      body: { remoteImages: 'sometimes' },
      expectStatus: 400,
      legacySkip: 'new keys (#49): the old backend ignores them',
    },
    {
      name: 'bad weekStart',
      body: { weekStart: 'friday' },
      expectStatus: 400,
      legacySkip: 'new keys (#49): the old backend ignores them',
    },
    {
      name: 'bad time zone',
      body: { calendarTimezone: '+01:00' },
      expectStatus: 400,
      legacySkip: 'new keys (#49): the old backend ignores them',
    },
    {
      name: 'bad undo delay',
      body: { undoSendDelay: 7 },
      expectStatus: 400,
      legacySkip: 'new keys (#49): the old backend ignores them',
    },
  ],
  'auth.whitelistAdd': { body: { type: 'domain', value: 'contract.plimail.test' } },
  'auth.updateRecoveryEmail': {
    // The new backend asks for the current password (or a fresh confirmation); the old one ignores it.
    body: (ctx) => ({ email: null, currentPassword: ctx.admin.password }),
  },
  'auth.recoveryEmailConfirmPage': {
    name: 'unknown token',
    anonymous: true,
    query: { token: 'f'.repeat(64) },
    expectStatus: 400,
    legacySkip: 'new route: the old backend set the recovery email without confirmation',
  },
  'auth.confirmRecoveryEmail': {
    name: 'unknown token',
    anonymous: true,
    query: { token: 'f'.repeat(64) },
    expectStatus: 400,
    legacySkip: 'new route: the old backend set the recovery email without confirmation',
  },
  'auth.changePassword': [
    {
      name: 'wrong current password',
      body: (ctx) => ({ currentPassword: 'not-the-password', newPassword: `${ctx.admin.password}-2` }),
      expectStatus: 403,
    },
    {
      // Not the admin: a changed password ends the other sessions and the API tokens of its user, and confirms
      // nothing for an hour (specs/api/admin.md#adminbackupreauth), which the admin cases after this one need.
      name: 'ok, then back',
      client: asInvited('password'),
      body: { currentPassword: INVITED_PASSWORD, newPassword: `${INVITED_PASSWORD}-2` },
      after: async (ctx) => {
        const { client } = await invitedUser(ctx, 'password');
        const back = await client.post('/api/auth/password', {
          currentPassword: `${INVITED_PASSWORD}-2`,
          newPassword: INVITED_PASSWORD,
        });
        if (back.status !== 200) throw new Error(`restoring the password answered ${back.status}`);
      },
    },
  ],
  'auth.deletionStatus': { client: deletionUser, legacySkip: NEW_ROUTE },
  'auth.scheduleDeletion': [
    {
      // The run's admin is the instance's only one.
      name: 'last administrator',
      body: (ctx) => ({ password: ctx.admin.password, confirmation: 'supprimer' }),
      expectStatus: 409,
      legacySkip: NEW_ROUTE,
    },
    {
      name: 'wrong password',
      client: deletionUser,
      body: { password: 'not-the-password', confirmation: 'supprimer' },
      expectStatus: 403,
      legacySkip: NEW_ROUTE,
    },
    {
      name: 'ok, then cancelled',
      client: deletionUser,
      body: { password: INVITED_PASSWORD, confirmation: 'supprimer' },
      after: async (ctx) => {
        const cancelled = await (await deletionUser(ctx)).request('DELETE', '/api/auth/account/deletion');
        if (cancelled.status !== 200) throw new Error(`cancelling the deletion answered ${cancelled.status}`);
      },
      legacySkip: NEW_ROUTE,
    },
  ],
  'auth.cancelDeletion': { client: deletionUser, legacySkip: NEW_ROUTE },
  'auth.forgotPassword': {
    anonymous: true,
    // No system email is configured at that point: nothing is sent.
    body: { email: 'nobody@contract.plimail.test' },
  },
  'auth.resetPassword': {
    name: 'unknown token',
    anonymous: true,
    body: { token: 'no-such-token', password: 'whatever-password' },
    expectStatus: 400,
  },
  'auth.pushVapidKey': { name: 'not configured', expectStatus: 503 },
  'auth.pushSubscribe': {
    body: (ctx) => ({ endpoint: pushEndpoint(ctx), keys: { p256dh: 'contract-key', auth: 'contract-auth' } }),
  },
  'auth.pushUnsubscribe': { body: (ctx) => ({ endpoint: pushEndpoint(ctx) }) },
  // The totp routes share a per-user budget of 5 calls per 15 minutes: a fresh user each run.
  'auth.sessions': { name: 'ok', legacySkip: 'new route (#49): the old backend has none' },
  'auth.stillActing': { name: 'ok', legacySkip: 'new route: the old backend has none' },
  'auth.deviceLogin': [
    {
      name: 'ok',
      anonymous: true,
      body: (ctx) => ({ ...credentials(ctx), deviceName: `contract ${ctx.runId}`, platform: 'other' }),
      legacySkip: 'new route (native apps): the old backend has none',
    },
    {
      name: 'wrong password',
      anonymous: true,
      body: (ctx) => ({
        username: ctx.admin.username,
        password: 'not-the-password',
        deviceName: 'contract',
        platform: 'other',
      }),
      expectStatus: 401,
      legacySkip: 'new route (native apps): the old backend has none',
    },
    {
      name: 'no device name',
      anonymous: true,
      body: credentials,
      expectStatus: 400,
      legacySkip: 'new route (native apps): the old backend has none',
    },
  ],
  'auth.deviceEnrollmentSetup': {
    name: 'unknown enrollment token',
    anonymous: true,
    body: () => ({ enrollmentToken: 'A'.repeat(43) }),
    expectStatus: 400,
    legacySkip: 'new route (native apps): the old backend has none',
  },
  'auth.deviceEnrollmentEnable': {
    name: 'unknown enrollment token',
    anonymous: true,
    body: () => ({ enrollmentToken: 'A'.repeat(43), code: '123456' }),
    expectStatus: 400,
    legacySkip: 'new route (native apps): the old backend has none',
  },
  'auth.deviceRefresh': [
    {
      name: 'a device token swaps itself',
      anonymous: true,
      headers: async (ctx) => {
        const signedIn = await ctx.http.post('/api/auth/device-login', {
          ...credentials(ctx),
          deviceName: `contract refresh ${ctx.runId}`,
          platform: 'other',
        });
        const token = (signedIn.body as { token?: string }).token;
        if (!token) throw new Error(`auth.deviceLogin answered ${signedIn.status}`);
        return { authorization: `Bearer ${token}` };
      },
      legacySkip: 'new route (native apps): the old backend has none',
    },
    {
      name: 'a cookie session cannot refresh',
      expectStatus: 400,
      legacySkip: 'new route (native apps): the old backend has none',
    },
  ],
  'auth.listDevices': { name: 'ok', legacySkip: 'new route (native apps): the old backend has none' },
  'auth.revokeDevice': [
    {
      name: 'unknown device',
      params: { id: NO_ID },
      expectStatus: 404,
      legacySkip: 'new route (native apps): the old backend has none',
    },
    {
      name: 'a device of its own',
      params: async (ctx) => {
        const signedIn = await ctx.http.post('/api/auth/device-login', {
          ...credentials(ctx),
          deviceName: `contract revoke ${ctx.runId}`,
          platform: 'other',
        });
        const id = (signedIn.body as { device?: { id?: string } }).device?.id;
        if (!id) throw new Error(`auth.deviceLogin answered ${signedIn.status}`);
        return { id };
      },
      legacySkip: 'new route (native apps): the old backend has none',
    },
  ],
  'auth.revokeSession': [
    {
      name: 'unknown handle',
      params: { id: '0'.repeat(32) },
      expectStatus: 404,
      legacySkip: 'new route (#49): the old backend has none',
    },
    {
      // A session of its own: the second one is still needed by lock and unlock.
      name: 'another session',
      params: async (ctx) => {
        const other = await ctx.signIn();
        // Its own list marks its own handle as `current`.
        const list = await other.get('/api/auth/sessions');
        const sessions = (list.body as { sessions?: { id: string; current: boolean }[] }).sessions ?? [];
        const found = sessions.find((s) => s.current);
        if (!found) throw new Error(`the new session does not list itself (${list.status})`);
        return { id: found.id };
      },
      legacySkip: 'new route (#49): the old backend has none',
    },
  ],
  'auth.revokeOtherSessions': {
    name: 'invited user, no other session',
    client: async (ctx) => (await invitedUser(ctx, 'sessions')).client,
    legacySkip: 'new route (#49): the old backend has none',
  },
  'auth.events': [
    { name: 'ok', query: { limit: '5' }, legacySkip: 'new route (#49): the old backend has none' },
    {
      name: 'bad date',
      query: { before: 'yesterday' },
      expectStatus: 400,
      legacySkip: 'new route (#49): the old backend has none',
    },
  ],
  'totp.enable': [
    { name: 'wrong code', client: totpUser, body: { code: '000000' }, expectStatus: 400 },
    {
      // A right code, in a session that just signed in: the password is asked for all the same.
      name: 'no password',
      client: totpOwner,
      body: async (ctx) => ({ code: await ownerCode(ctx) }),
      expectStatus: 403,
      legacySkip: NEW_TOTP,
    },
    {
      name: 'ok',
      client: totpOwner,
      // The other session begins its own set-up first (the next case).
      before: async (ctx) => void (await totpOtherSession(ctx)),
      body: async (ctx) => ({ code: await ownerCode(ctx), password: INVITED_PASSWORD }),
      legacySkip: NEW_TOTP,
    },
    {
      // Set up in a second session before the first one turned it on.
      name: 'on already',
      client: totpOtherSession,
      body: async (ctx) => ({
        code: await totpCode(stored<string>(ctx, 'totp:second')),
        password: INVITED_PASSWORD,
      }),
      expectStatus: 409,
      legacySkip: NEW_TOTP,
    },
  ],
  // Read phase for the first (the default of a GET), write phase, once it is on, for the second.
  'totp.setup': [
    { name: 'ok' },
    {
      name: 'on already',
      phase: 'destroy',
      client: totpOwner,
      expectStatus: 409,
      legacySkip: NEW_TOTP,
    },
  ],
  'totp.cancel': { client: totpUser },
  // Answers ok even when two-factor is off (the code is asked for only once it is on).
  'totp.disable': { client: totpUser, body: { password: INVITED_PASSWORD, code: '000000' } },
  'totp.recoveryCodesStatus': {
    name: 'two-factor off',
    client: totpUser,
    legacySkip: 'new route: the old backend has no recovery codes',
  },
  'totp.recoveryCodes': [
    {
      // The re-authentication comes first: a wrong password is refused before two-factor is looked at.
      name: 'wrong password',
      client: totpUser,
      body: { password: 'not-the-password' },
      expectStatus: 403,
      legacySkip: 'new route: the old backend has no recovery codes',
    },
    {
      name: 'two-factor off',
      client: totpUser,
      body: { password: INVITED_PASSWORD },
      expectStatus: 400,
      legacySkip: 'new route: the old backend has no recovery codes',
    },
  ],
  'passkeys.loginOptions': { anonymous: true },
  'passkeys.loginVerify': {
    name: 'bogus answer',
    anonymous: true,
    body: { response: { id: 'bogus' } },
    expectStatus: 400,
  },
  'passkeys.confirmOptions': { name: 'no passkey', expectStatus: 409 },
  'passkeys.confirmVerify': {
    name: 'bogus answer',
    body: { response: { id: 'bogus' } },
    expectStatus: 400,
  },
  'passkeys.registrationOptions': { body: (ctx) => ({ password: ctx.admin.password }) },
  'passkeys.registrationVerify': {
    name: 'bogus answer',
    body: { response: {} },
    expectStatus: 400,
  },
  'passkeys.rename': { name: 'unknown', params: { id: NO_ID }, body: { name: 'x' }, expectStatus: 404 },
  'passkeys.remove': {
    name: 'unknown',
    params: { id: NO_ID },
    body: (ctx) => ({ password: ctx.admin.password }),
    expectStatus: 404,
  },
  'oidc.linkConfirm': [
    {
      name: 'V1: no SSO',
      body: (ctx) => ({ password: ctx.admin.password }),
      expectStatus: 400,
      legacySkip: 'V1.1-empty: the old backend links the pending identity',
    },
    {
      name: 'legacy',
      body: (ctx) => ({ password: ctx.admin.password }),
      newSkip: 'V1 answers 400, the V1 case above checks it',
    },
  ],
  'oidc.unlinkIdentity': { name: 'unknown', params: { id: NO_ID }, expectStatus: 404 },
  // Last of all: it ends the main session (and closes its WebSocket).
  'auth.logout': { phase: 'last' },
});
