// Personal API tokens (specs/api/api-tokens.md): Settings > Security lists, creates and revokes them with the
// browser session; a token itself only asks who it is here (`apiTokens.self`). The list, create and revoke
// routes are on no allowlist, so a token never reaches them.
import { API_TOKEN_EXPIRY_DAYS, API_TOKEN_MAX, API_TOKEN_SCOPES, apiTokensRoutes } from '@plimail/contract';
import {
  type ConfirmedWith,
  countApiTokens,
  createApiToken,
  listApiTokens,
  readTokenPolicy,
  revokeApiToken,
  tokensEnabled,
} from '../auth/apiTokens.ts';
import { logAuthEvent } from '../auth/events.ts';
import { clientIp, reauthAttempt, tooMany } from '../auth/http.ts';
import { SECOND_FACTOR_LIMIT } from '../auth/limits.ts';
import { mfaRequiredOf } from '../auth/mfaPolicy.ts';
import { newMeans } from '../auth/newMeans.ts';
import { verifyPassword } from '../auth/password.ts';
import { sessionEpochOf } from '../auth/sessionEpoch.ts';
import { decryptTotpSecret, normalizeCode, useTotpCode } from '../auth/totp.ts';
import type { Api } from '../route.ts';
import { byId, type Ctx, UUID_RE } from './helpers.ts';

type Reauth = 'password' | 'totp' | 'totpSetup' | 'oidc';
type ReauthUser = {
  id: string;
  username: string;
  password_hash: string | null;
  totp_enabled: boolean;
  totp_secret: string | null;
};

const DAY_MS = 24 * 60 * 60 * 1000;
const TOKENS_OFF = { error: 'API tokens are turned off on this server', code: 'tokens_off' } as const;

export function registerApiTokenRoutes(api: Api): void {
  const R = byId(apiTokensRoutes);
  const { deps } = api;
  const now = () => deps.auth.now();

  const reauthUser = (userId: string) =>
    deps.db
      .selectFrom('users')
      .select(['id', 'username', 'password_hash', 'totp_enabled', 'totp_secret'])
      .where('id', '=', userId)
      .executeTakeFirst() as Promise<ReauthUser | undefined>;

  /** What confirms a new token for this user under the server's sign-in policy. */
  const reauthFor = async (
    user: ReauthUser,
    policy: Awaited<ReturnType<typeof readTokenPolicy>>,
  ): Promise<Reauth> => {
    if (!user.password_hash || policy.internal_auth_disabled === 'true') return 'oidc';
    if (user.totp_enabled) return 'totp';
    if (await mfaRequiredOf(deps.db, user.id, policy)) return 'totpSetup';
    return 'password';
  };

  /** The confirmation of the body, or the answer refusing it. Never 401: the web app signs out on one. */
  async function confirm(
    c: Ctx,
    user: ReauthUser,
    reauth: Reauth,
    body: { password?: string | undefined; totpCode?: string | undefined },
  ): Promise<{ confirmedWith: ConfirmedWith } | Response> {
    const ip = clientIp(c);
    if ((reauth === 'totp' || reauth === 'password') && (await newMeans(deps.db, user.id, now()))[reauth]) {
      return c.json(
        {
          error:
            'This was changed less than an hour ago and cannot confirm an API token yet. Try again later.',
          code: 'means_too_new',
          reauth,
        },
        403,
      );
    }
    if (reauth === 'totp') {
      const key = `api-token-totp:${user.id}`;
      const limit = deps.auth.limiter.consume(key, SECOND_FACTOR_LIMIT.max, SECOND_FACTOR_LIMIT.windowMs);
      if (limit.limited) {
        return tooMany(c, limit.resetMs, {
          error: 'Too many attempts. Try again later.',
          code: 'rate_limited',
          reauth,
        });
      }
      const code = normalizeCode(body.totpCode ?? '');
      const secret = decryptTotpSecret(user.totp_secret, deps.config.encryptionKey, deps.log);
      // A code confirms once, as at sign-in: its step is claimed for the user (auth/totp.ts).
      if (!code || !secret || !(await useTotpCode(deps.db, user.id, secret, code, now()))) {
        if (code) {
          void logAuthEvent(deps.db, deps.log, 'totp_fail', {
            userId: user.id,
            username: user.username,
            ip,
            success: false,
          });
        }
        return c.json(
          { error: 'Confirm with your current two-factor code', code: 'wrong_code', reauth },
          400,
        );
      }
      deps.auth.limiter.reset(key);
      return { confirmedWith: 'totp' };
    }
    if (reauth === 'password') {
      const attempt = reauthAttempt(c);
      if (attempt.limited) {
        return tooMany(c, attempt.resetMs, {
          error: 'Too many attempts. Try again later.',
          code: 'rate_limited',
          reauth,
        });
      }
      const password = body.password ?? '';
      if (!password || !(await verifyPassword(password, user.password_hash ?? ''))) {
        if (password) {
          void logAuthEvent(deps.db, deps.log, 'login_fail', {
            userId: user.id,
            username: user.username,
            ip,
            success: false,
          });
        }
        return c.json({ error: 'Incorrect password', code: 'wrong_password', reauth }, 400);
      }
      attempt.succeeded();
      return { confirmedWith: 'password' };
    }
    if (reauth === 'totpSetup') {
      return c.json(
        {
          error: 'This server requires two-factor authentication. Set up an authenticator app first.',
          code: 'totp_setup_required',
          reauth,
        },
        403,
      );
    }
    return c.json(
      { error: 'Sign in with a password to create API tokens on this server.', code: 'sso_only', reauth },
      403,
    );
  }

  api.route(R['apiTokens.self'], async (c) => {
    // 401 rather than 404, so a client can tell a token that never arrived (a proxy that drops the header)
    // from a server without tokens.
    const token = c.get('session').apiToken;
    if (!token) return c.json({ error: 'This endpoint needs an API token' }, 401);
    return c.json(
      {
        id: token.id,
        name: token.name,
        scopes: [...token.scopes],
        createdAt: token.createdAt.toISOString(),
        expiresAt: token.expiresAt.toISOString(),
        username: token.username,
      },
      200,
    );
  });

  api.route(R['apiTokens.list'], async (c) => {
    const user = await reauthUser(c.get('userId'));
    if (!user) return c.json({ error: 'Not authenticated' }, 401);
    const policy = await readTokenPolicy(deps.db);
    return c.json(
      {
        enabled: tokensEnabled(policy),
        reauth: await reauthFor(user, policy),
        expiryChoices: [...API_TOKEN_EXPIRY_DAYS],
        maxTokens: API_TOKEN_MAX,
        tokens: await listApiTokens(deps.db, user.id, now()),
      },
      200,
    );
  });

  api.route(R['apiTokens.create'], async (c, { body }) => {
    const policy = await readTokenPolicy(deps.db);
    if (!tokensEnabled(policy)) return c.json(TOKENS_OFF, 403);
    const user = await reauthUser(c.get('userId'));
    if (!user) return c.json({ error: 'Not authenticated' }, 401);
    if (!(API_TOKEN_EXPIRY_DAYS as readonly number[]).includes(body.expiresInDays)) {
      return c.json(
        { error: `Choose an expiry of ${API_TOKEN_EXPIRY_DAYS.join(', ')} days`, code: 'bad_expiry' },
        400,
      );
    }
    const limitReached = {
      error: `You already have ${API_TOKEN_MAX} API tokens. Revoke one to create another.`,
      code: 'limit',
    };
    // Checked again when the token is stored; this answers before a two-factor code is spent.
    if ((await countApiTokens(deps.db, user.id)) >= API_TOKEN_MAX) return c.json(limitReached, 409);

    const reauth = await reauthFor(user, policy);
    const confirmed = await confirm(c, user, reauth, body);
    if (confirmed instanceof Response) return confirmed;

    const at = now();
    const result = await createApiToken(deps.db, {
      userId: user.id,
      confirmed: user,
      epoch: sessionEpochOf(c.get('session').data),
      confirmedWith: confirmed.confirmedWith,
      name: body.name,
      scopes: API_TOKEN_SCOPES.filter((s) => body.scopes.includes(s)),
      expiresAt: new Date(at + body.expiresInDays * DAY_MS),
      now: at,
    });
    if ('refused' in result) {
      if (result.refused === 'limit') return c.json(limitReached, 409);
      // Not 401: the web app signs out on one. The card reloads and shows what confirms a token now.
      return c.json(
        {
          error:
            'Your sign-in settings or the server policy changed while this token was being created. Confirm again.',
          code: 'sign_in_changed',
        },
        409,
      );
    }
    const { apiToken } = result.created;
    void logAuthEvent(deps.db, deps.log, 'api_token_created', {
      userId: user.id,
      username: user.username,
      ip: clientIp(c),
      success: true,
    });
    deps.log.info(
      { userId: user.id, tokenId: apiToken.id, scopes: apiToken.scopes, expiresAt: apiToken.expiresAt },
      'api token created',
    );
    return c.json(result.created, 201);
  });

  api.route(R['apiTokens.revoke'], async (c, { params }) => {
    const userId = c.get('userId');
    const name = UUID_RE.test(params.id) ? await revokeApiToken(deps.db, userId, params.id) : null;
    if (name === null) return c.json({ error: 'API token not found' }, 404);
    void logAuthEvent(deps.db, deps.log, 'api_token_revoked', {
      userId,
      username: c.get('session').data.username as string | undefined,
      ip: clientIp(c),
      success: true,
    });
    deps.log.info({ userId, tokenId: params.id }, 'api token revoked');
    return c.json({ ok: true as const }, 200);
  });
}
