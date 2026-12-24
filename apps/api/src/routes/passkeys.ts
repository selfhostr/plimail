// Passkeys: sign-in with a discoverable credential, and the user's list in Settings
// (specs/api/auth.md#passkeysstatus to #passkeysremove). Credentials are stored as the old backend
// stored them: credential id base64url, COSE public key bytes, counter, transports JSON.
import { authRoutes } from '@plimail/contract';
import {
  type AuthenticationResponseJSON,
  type AuthenticatorTransport,
  generateAuthenticationOptions,
  generateRegistrationOptions,
  type RegistrationResponseJSON,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from '@simplewebauthn/server';
import { sql } from 'kysely';
import { confirmIdentity } from '../auth/adminConfirmation.ts';
import { logAuthEvent } from '../auth/events.ts';
import { clientIp, completeSignIn, signInBudgetHit, TOO_MANY, tooMany, USER_COLUMNS } from '../auth/http.ts';
import { PASSKEY_OPTIONS_LIMIT, rateLimitAddress } from '../auth/limits.ts';
import { newUntil } from '../auth/newMeans.ts';
import {
  CHALLENGE_TTL_MS,
  cleanPasskeyName,
  MAX_PASSKEYS,
  type PasskeyChallenge,
  passkeyView,
  type RelyingParty,
  relyingParty,
  userHandle,
  userHandleBase64Url,
} from '../auth/passkeys.ts';
import { verifyPassword } from '../auth/password.ts';
import { securityNotice } from '../auth/securityNotice.ts';
import { sessionEpochOf, sessionEpochSql } from '../auth/sessionEpoch.ts';
import { passwordLoginDisabled } from '../auth/settings.ts';
import type { Api } from '../route.ts';
import { byId, type Ctx, loose, UUID_RE } from './helpers.ts';

const PASSWORD_LOGIN_OFF = {
  error: 'Sign-in with a password or a passkey is disabled. Please sign in with your SSO provider.',
  code: 'passwordLoginOff',
};
const CHALLENGE_GONE = {
  error: 'This request has expired or was already used. Try again.',
  code: 'challenge',
};
/** A passkey added less than an hour ago signs in, but confirms nothing yet (auth/newMeans.ts). */
const PASSKEY_TOO_NEW = {
  error: 'This passkey was added less than an hour ago and cannot confirm your identity yet.',
  code: 'means_too_new',
};
const VIEW_COLUMNS = ['id', 'name', 'created_at', 'last_used_at', 'backed_up'] as const;

const transportsOf = (v: unknown): AuthenticatorTransport[] =>
  Array.isArray(v) ? (v.filter((t) => typeof t === 'string') as AuthenticatorTransport[]) : [];

export function registerPasskeyRoutes(api: Api): void {
  const R = byId(authRoutes);
  const { deps } = api;
  const rp = () => relyingParty(deps.config.appUrl, deps.config.frontendUrl);

  const unavailable = (c: Ctx) => {
    const p = rp();
    if (p.available) return null;
    return c.json(
      { error: 'Passkeys are not available at this server address.', code: 'unavailable', reason: p.reason },
      409,
    );
  };

  /**
   * The registration challenge lives in the session, and a device-token session is never stored: the
   * verify step would always answer `challenge`. A native app is told so up front
   * (specs/api/auth.md#passkeysregistrationoptions).
   */
  const deviceSession = (c: Ctx) =>
    c.get('session').deviceId
      ? c.json(
          {
            error: 'Add passkeys from the web app; they cannot be added from a device.',
            code: 'device_session',
          },
          400,
        )
      : null;

  const rememberChallenge = (
    c: Ctx,
    purpose: PasskeyChallenge['purpose'],
    challenge: string,
    userId: string | null,
  ) => {
    const value: PasskeyChallenge = { purpose, challenge, userId, until: deps.auth.now() + CHALLENGE_TTL_MS };
    c.get('session').data.passkeyChallenge = value;
  };

  /** Removes the session's challenge whatever happens next; returns it when valid and never used before. */
  const takeChallenge = (c: Ctx, purpose: PasskeyChallenge['purpose']): string | null => {
    const session = c.get('session');
    const pending = session.data.passkeyChallenge as PasskeyChallenge | undefined;
    delete session.data.passkeyChallenge;
    if (!pending || pending.purpose !== purpose || typeof pending.challenge !== 'string') return null;
    if (!(pending.until > deps.auth.now())) return null;
    if (purpose !== 'login' && pending.userId !== session.userId) return null;
    return deps.auth.once.first(`passkey_challenge:${pending.challenge}`, CHALLENGE_TTL_MS)
      ? pending.challenge
      : null;
  };

  /** Whether `response` answers `challenge` with this passkey. Moves its counter and marks it used. */
  const assertionHolds = async (
    p: Extract<RelyingParty, { available: true }>,
    challenge: string,
    response: AuthenticationResponseJSON,
    passkey: {
      id: string;
      credential_id: string;
      public_key: Buffer;
      counter: string | number | bigint;
      transports: unknown;
    },
  ): Promise<boolean> => {
    let info: { newCounter: number; credentialBackedUp: boolean };
    try {
      const v = await verifyAuthenticationResponse({
        response,
        expectedChallenge: challenge,
        expectedOrigin: p.origins,
        expectedRPID: p.rpId,
        credential: {
          id: passkey.credential_id,
          publicKey: new Uint8Array(passkey.public_key),
          counter: Number(passkey.counter),
          transports: transportsOf(passkey.transports),
        },
        requireUserVerification: true,
      });
      if (!v.verified) return false;
      info = v.authenticationInfo;
    } catch (err) {
      deps.log.warn({ err, passkeyId: passkey.id }, 'passkey refused');
      return false;
    }
    // The counter must go up (0 stays 0 for authenticators without one); checked in the UPDATE so two
    // requests with the same assertion cannot both pass.
    const moved = await deps.db
      .updateTable('passkeys')
      .set({
        counter: info.newCounter,
        backed_up: info.credentialBackedUp === true,
        last_used_at: sql`NOW()`,
      })
      .where('id', '=', passkey.id)
      .where(sql<boolean>`(counter < ${info.newCounter} OR (counter = 0 AND ${info.newCounter}::bigint = 0))`)
      .executeTakeFirst();
    if (Number(moved.numUpdatedRows) > 0) return true;
    deps.log.warn({ passkeyId: passkey.id }, 'passkey refused: the counter did not go up');
    return false;
  };

  /** The account password again, before adding or removing a passkey. Returns the user, or the answer. */
  const confirmWithPassword = async (
    c: Ctx,
    password: unknown,
  ): Promise<{ refusal: Response } | { refusal?: undefined; user: { id: string; username: string } }> => {
    const user = await deps.db
      .selectFrom('users')
      .select(['id', 'username', 'password_hash'])
      .where('id', '=', c.get('userId'))
      .executeTakeFirst();
    if (!user) return { refusal: c.json({ error: 'User not found' }, 404) };
    if (await passwordLoginDisabled(deps.db)) return { refusal: c.json(PASSWORD_LOGIN_OFF, 403) };
    if (!user.password_hash) {
      return {
        refusal: c.json(
          { error: 'Your account has no password to confirm with. Passkeys need one.', code: 'noPassword' },
          403,
        ),
      };
    }
    const budget = await signInBudgetHit(c, {
      error: 'Too many attempts. Try again later.',
      reauth: 'password',
    });
    if (budget instanceof Response) return { refusal: budget };
    const wrong = { refusal: c.json({ error: 'Incorrect password', reauth: 'password' }, 400) };
    if (typeof password !== 'string' || password === '') return wrong;
    if (!(await verifyPassword(password, user.password_hash))) {
      void logAuthEvent(deps.db, deps.log, 'login_fail', {
        userId: user.id,
        username: user.username,
        ip: clientIp(c),
        success: false,
      });
      return wrong;
    }
    budget.release();
    return { user };
  };

  api.route(R['passkeys.status'], (c) => {
    const p = rp();
    return c.json(
      p.available
        ? { available: true as const, rpId: p.rpId }
        : { available: false as const, reason: p.reason },
    );
  });

  api.route(R['passkeys.loginOptions'], async (c) => {
    const { max, windowMs } = PASSKEY_OPTIONS_LIMIT;
    const r = deps.auth.limiter.consume(`passkey-options:${rateLimitAddress(clientIp(c))}`, max, windowMs);
    if (r.limited) return tooMany(c, r.resetMs, { error: TOO_MANY });
    const p = rp();
    if (!p.available) return unavailable(c) as Response;
    if (await passwordLoginDisabled(deps.db)) return c.json(PASSWORD_LOGIN_OFF, 403);
    const options = await generateAuthenticationOptions({
      rpID: p.rpId,
      userVerification: 'required',
      timeout: CHALLENGE_TTL_MS,
    });
    rememberChallenge(c, 'login', options.challenge, null);
    return c.json({ options });
  });

  api.route(loose(R['passkeys.loginVerify']), async (c, { body }) => {
    const budget = await signInBudgetHit(c);
    if (budget instanceof Response) return budget;
    const p = rp();
    if (!p.available) return unavailable(c) as Response;
    const challenge = takeChallenge(c, 'login');
    if (await passwordLoginDisabled(deps.db)) return c.json(PASSWORD_LOGIN_OFF, 403);
    const response = body.response as AuthenticationResponseJSON | undefined;
    if (!response || typeof response !== 'object' || typeof response.id !== 'string' || !response.id) {
      return c.json({ error: 'Passkey response required' }, 400);
    }
    if (!challenge) return c.json(CHALLENGE_GONE, 400);

    const ip = clientIp(c);
    const failed = (who: { username?: string; userId?: string } = {}) => {
      void logAuthEvent(deps.db, deps.log, 'login_fail', { ...who, ip, success: false });
      return c.json({ error: 'This passkey could not sign you in.' }, 401);
    };
    const passkey = await deps.db
      .selectFrom('passkeys')
      .selectAll()
      .where('credential_id', '=', response.id)
      .executeTakeFirst();
    if (!passkey) return failed();
    const user = await deps.db
      .selectFrom('users')
      .select([...USER_COLUMNS, sessionEpochSql.as('session_epoch')])
      .where('id', '=', passkey.user_id)
      .executeTakeFirst();
    if (!user) return failed();
    const who = { username: user.username, userId: user.id };
    // No limit on the account: a signature cannot be guessed, and wrong passwords must not hold a passkey back.
    const handle = response.response?.userHandle;
    if (handle && handle !== userHandleBase64Url(user.id)) return failed(who);

    if (!(await assertionHolds(p, challenge, response, passkey))) return failed(who);
    budget.release();
    return c.json(await completeSignIn(c, user, 'login_success', user.session_epoch));
  });

  // « Confirm it is you » with a passkey (auth/adminConfirmation.ts), for whoever has no password at hand or lost
  // their authenticator. The passkey verifies its user, as at sign-in, where it stands for both factors.
  api.route(R['passkeys.confirmOptions'], async (c) => {
    const device = deviceSession(c);
    if (device) return device;
    const { max, windowMs } = PASSKEY_OPTIONS_LIMIT;
    const r = deps.auth.limiter.consume(`passkey-confirm:${c.get('userId')}`, max, windowMs);
    if (r.limited) return tooMany(c, r.resetMs, { error: TOO_MANY });
    const p = rp();
    if (!p.available) return unavailable(c) as Response;
    if (await passwordLoginDisabled(deps.db)) return c.json(PASSWORD_LOGIN_OFF, 403);
    const own = await deps.db
      .selectFrom('passkeys')
      .select(['credential_id', 'transports', 'created_at'])
      .where('user_id', '=', c.get('userId'))
      .execute();
    if (own.length === 0) return c.json({ error: 'You have no passkey yet.', code: 'noPasskey' }, 409);
    const older = own.filter((row) => newUntil(row.created_at, deps.auth.now()) === null);
    if (older.length === 0) return c.json(PASSKEY_TOO_NEW, 409);
    const options = await generateAuthenticationOptions({
      rpID: p.rpId,
      userVerification: 'required',
      timeout: CHALLENGE_TTL_MS,
      allowCredentials: older.map((row) => ({
        id: row.credential_id,
        transports: transportsOf(row.transports),
      })),
    });
    rememberChallenge(c, 'confirm', options.challenge, c.get('userId'));
    return c.json({ options });
  });

  api.route(loose(R['passkeys.confirmVerify']), async (c, { body }) => {
    const device = deviceSession(c);
    if (device) return device;
    const budget = await signInBudgetHit(c);
    if (budget instanceof Response) return budget;
    const p = rp();
    if (!p.available) return unavailable(c) as Response;
    const challenge = takeChallenge(c, 'confirm');
    if (await passwordLoginDisabled(deps.db)) return c.json(PASSWORD_LOGIN_OFF, 403);
    const response = body.response as AuthenticationResponseJSON | undefined;
    if (!response || typeof response !== 'object' || typeof response.id !== 'string' || !response.id) {
      return c.json({ error: 'Passkey response required' }, 400);
    }
    if (!challenge) return c.json(CHALLENGE_GONE, 400);
    // Only the user's own: somebody else's passkey confirms nothing here.
    const passkey = await deps.db
      .selectFrom('passkeys')
      .selectAll()
      .where('credential_id', '=', response.id)
      .where('user_id', '=', c.get('userId'))
      .executeTakeFirst();
    if (!passkey || !(await assertionHolds(p, challenge, response, passkey))) {
      void logAuthEvent(deps.db, deps.log, 'login_fail', {
        userId: c.get('userId'),
        username: c.get('session').data.username,
        ip: clientIp(c),
        success: false,
      });
      // Never 401: the web app signs out on one.
      return c.json({ error: 'The passkey could not be verified.', code: 'rejected' }, 400);
    }
    budget.release();
    if (newUntil(passkey.created_at, deps.auth.now()) !== null) return c.json(PASSKEY_TOO_NEW, 400);
    return c.json({ confirmedUntil: new Date(confirmIdentity(c, deps.auth.now())).toISOString() });
  });

  api.route(R['passkeys.list'], async (c) => {
    const rows = await deps.db
      .selectFrom('passkeys')
      .select(VIEW_COLUMNS)
      .where('user_id', '=', c.get('userId'))
      .orderBy('created_at')
      .execute();
    return c.json({ passkeys: rows.map(passkeyView) });
  });

  api.route(loose(R['passkeys.registrationOptions']), async (c, { body }) => {
    const device = deviceSession(c);
    if (device) return device;
    const p = rp();
    if (!p.available) return unavailable(c) as Response;
    const confirmed = await confirmWithPassword(c, body.password);
    if (confirmed.refusal) return confirmed.refusal;
    const { user } = confirmed;
    const existing = await deps.db
      .selectFrom('passkeys')
      .select(['credential_id', 'transports'])
      .where('user_id', '=', user.id)
      .execute();
    if (existing.length >= MAX_PASSKEYS) {
      return c.json({ error: `At most ${MAX_PASSKEYS} passkeys per account.`, code: 'tooMany' }, 409);
    }
    const profile = await deps.db
      .selectFrom('users')
      .select('display_name')
      .where('id', '=', user.id)
      .executeTakeFirst();
    const options = await generateRegistrationOptions({
      rpName: 'Plimail',
      rpID: p.rpId,
      userName: user.username,
      userID: userHandle(user.id),
      userDisplayName: profile?.display_name || user.username,
      timeout: CHALLENGE_TTL_MS,
      attestationType: 'none',
      excludeCredentials: existing.map((row) => ({
        id: row.credential_id,
        transports: transportsOf(row.transports),
      })),
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
    });
    rememberChallenge(c, 'register', options.challenge, user.id);
    return c.json({ options });
  });

  api.route(loose(R['passkeys.registrationVerify']), async (c, { body }) => {
    const device = deviceSession(c);
    if (device) return device;
    const p = rp();
    if (!p.available) return unavailable(c) as Response;
    const challenge = takeChallenge(c, 'register');
    const response = body.response as RegistrationResponseJSON | undefined;
    if (!response || typeof response !== 'object') return c.json({ error: 'Passkey response required' }, 400);
    if (!challenge) return c.json(CHALLENGE_GONE, 400);
    const rejected = { error: 'The passkey could not be verified.', code: 'rejected' };
    let info: NonNullable<Awaited<ReturnType<typeof verifyRegistrationResponse>>['registrationInfo']>;
    try {
      const v = await verifyRegistrationResponse({
        response,
        expectedChallenge: challenge,
        expectedOrigin: p.origins,
        expectedRPID: p.rpId,
        requireUserVerification: true,
      });
      if (!v.verified || !v.registrationInfo) return c.json(rejected, 400);
      info = v.registrationInfo;
    } catch (err) {
      deps.log.warn({ err }, 'new passkey refused');
      return c.json(rejected, 400);
    }
    const userId = c.get('userId');
    const name = cleanPasskeyName(body.name) || 'Passkey';
    const { credential } = info;
    // The limit is checked in the INSERT itself, so two registrations at once cannot pass it.
    // The user's row is held, and the session looked at again: a passkey that is being added while a reset or an
    // administrator ends every way in (auth/accessEnded.ts) is either removed by it or refused here.
    const added = await deps.db.transaction().execute(async (trx) => {
      const owner = await trx
        .selectFrom('users')
        .select('id')
        .where('id', '=', userId)
        .forUpdate()
        .executeTakeFirst();
      if (!owner) return 'signedOut' as const;
      // A statement of its own, after the wait for the row: it sees what was committed meanwhile.
      const { epoch } = await trx
        .selectFrom('users')
        .select(sessionEpochSql.as('epoch'))
        .where('id', '=', userId)
        .executeTakeFirstOrThrow();
      if (epoch !== sessionEpochOf(c.get('session').data)) return 'signedOut' as const;
      const row = await sql<{
        id: string;
        name: string;
        created_at: Date;
        last_used_at: Date | null;
        backed_up: boolean;
      }>`
      INSERT INTO passkeys (user_id, credential_id, public_key, counter, transports, device_type, backed_up, aaguid, name)
      SELECT ${userId}::uuid, ${credential.id}, ${Buffer.from(credential.publicKey)}, ${credential.counter},
             ${JSON.stringify(credential.transports ?? [])}::jsonb, ${info.credentialDeviceType},
             ${info.credentialBackedUp === true}, ${info.aaguid}, ${name}
       WHERE (SELECT COUNT(*) FROM passkeys WHERE user_id = ${userId}::uuid) < ${MAX_PASSKEYS}
      ON CONFLICT (credential_id) DO NOTHING
      RETURNING id, name, created_at, last_used_at, backed_up`.execute(trx);
      return row.rows[0];
    });
    if (added === 'signedOut') return c.json({ error: 'Not authenticated' }, 401);
    if (!added) {
      return c.json(
        { error: 'This passkey is already added, or the account has as many as it can.', code: 'notAdded' },
        409,
      );
    }
    void logAuthEvent(deps.db, deps.log, 'passkey_added', {
      userId,
      username: c.get('session').data.username,
      ip: clientIp(c),
      success: true,
    });
    securityNotice(c, userId, 'passkey_added');
    return c.json({ passkey: passkeyView(added) }, 201);
  });

  api.route(loose(R['passkeys.rename']), async (c, { params, body }) => {
    if (!UUID_RE.test(params.id)) return c.json({ error: 'Passkey not found' }, 404);
    const name = cleanPasskeyName(body.name);
    if (!name) return c.json({ error: 'Name required' }, 400);
    const row = await deps.db
      .updateTable('passkeys')
      .set({ name })
      .where('id', '=', params.id)
      .where('user_id', '=', c.get('userId'))
      .returning(VIEW_COLUMNS)
      .executeTakeFirst();
    if (!row) return c.json({ error: 'Passkey not found' }, 404);
    return c.json({ passkey: passkeyView(row) });
  });

  api.route(loose(R['passkeys.remove']), async (c, { params, body }) => {
    if (!UUID_RE.test(params.id)) return c.json({ error: 'Passkey not found' }, 404);
    const confirmed = await confirmWithPassword(c, body.password);
    if (confirmed.refusal) return confirmed.refusal;
    const { user } = confirmed;
    const removed = await deps.db
      .deleteFrom('passkeys')
      .where('id', '=', params.id)
      .where('user_id', '=', user.id)
      .executeTakeFirst();
    if (Number(removed.numDeletedRows) === 0) return c.json({ error: 'Passkey not found' }, 404);
    void logAuthEvent(deps.db, deps.log, 'passkey_removed', {
      userId: user.id,
      username: user.username,
      ip: clientIp(c),
      success: true,
    });
    return c.json({ ok: true as const });
  });
}
