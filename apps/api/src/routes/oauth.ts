// Linking a Google or Microsoft mail account with OAuth: specs/api/oauth.md. The start routes keep a pending
// flow in the session (state, nonce, PKCE verifier, user, account to repair) and send the browser to the
// provider; the callback takes the flow out of the session (one use), exchanges the code, links the account
// and sends the browser back with only a short code in the URL. The outcome waits in the session for
// `oauth.result`.
//
// The personal accounts of Microsoft sign in with a code instead (oauth/device.ts): plain JSON under `/api`, where
// the CSRF guard and the screen lock hold.
import { oauthRoutes } from '@plimail/contract';
import { scrubEmails } from '@plimail/core';
import type { Context } from 'hono';
import { addressVerifier } from '../accounts/autoVerify.ts';
import { classifyAccountError } from '../accounts/errorCodes.ts';
import { logAdminChange } from '../auth/adminAudit.ts';
import { checkDevice } from '../auth/deviceTokens.ts';
import { clientIp } from '../auth/http.ts';
import { rateLimitAddress } from '../auth/limits.ts';
import type { AppEnv } from '../env.ts';
import { sessionUser } from '../guards.ts';
import type { DeviceOutcome, DeviceOwner } from '../oauth/device.ts';
import { signInMethod } from '../oauth/method.ts';
import type { LinkResult } from '../oauth/service.ts';
import { authorizeUrl, newFlowSecrets, type Provider, type SignedIn, SignInError } from '../oauth/signin.ts';
import type { Api, RouteOptions } from '../route.ts';
import { Session } from '../session.ts';
import { MAX_ACCOUNTS_PER_USER } from './accounts.ts';

function pick<const Id extends string>(id: Id) {
  const route = oauthRoutes.find((r) => r.id === id);
  if (!route) throw new Error(`${id} must be in oauthRoutes`);
  return route as Extract<(typeof oauthRoutes)[number], { id: Id }>;
}

/** A pending flow lives this long: the time to go through the provider's consent page. */
export const FLOW_TTL_MS = 10 * 60 * 1000;
/** At most this many pending flows per session (several tabs); the oldest goes first. */
export const MAX_FLOWS = 5;
/** Starts per user and minute. */
export const STARTS_PER_MINUTE = 10;

type From = 'settings' | 'app';

/** What the session holds for one pending sign-in, under its `state`. */
export type PendingFlow = {
  provider: Provider;
  userId: string;
  verifier: string;
  nonce: string;
  accountId: string | null;
  loginHint: string | null;
  from: From;
  at: number;
};

type ErrorCode =
  | 'not_configured'
  | 'locked'
  | 'account_not_found'
  | 'session'
  | 'state'
  | 'denied'
  | 'provider'
  | 'exchange'
  | 'identity'
  | 'no_refresh_token'
  | 'scope'
  | 'wrong_account'
  | 'exists'
  | 'limit'
  | 'failed';

type Outcome =
  | { ok: true; provider: Provider; accountId: string; email: string; created: boolean }
  | { ok: false; provider: Provider; error: ErrorCode; signedInAs?: string; expected?: string };

/** A plain address: it only goes into a query string, the provider checks who actually signs in. */
const EMAIL_HINT_RE = /^[^\s<>"@]{1,64}@[^\s<>"@]{1,253}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function flowsOf(session: Session, now: number): Record<string, PendingFlow> {
  const raw = session.data.oauthFlows;
  // No prototype: a `state` such as `__proto__` or `constructor` names nothing.
  const out: Record<string, PendingFlow> = Object.create(null);
  if (!raw || typeof raw !== 'object') return out;
  for (const [state, flow] of Object.entries(raw as Record<string, PendingFlow>)) {
    if (flow && typeof flow === 'object' && now - flow.at < FLOW_TTL_MS && now >= flow.at) out[state] = flow;
  }
  return out;
}

function storeFlows(session: Session, flows: Record<string, PendingFlow>): void {
  if (Object.keys(flows).length === 0) delete session.data.oauthFlows;
  else session.data.oauthFlows = flows;
}

const back = (from: From) => (from === 'settings' ? '/settings/accounts' : '/');

/** The web's page that signs an account in again with a code. */
export const codePage = (accountId: string) => `/settings/accounts?signin=${accountId}`;

export function registerOAuthRoutes(api: Api): void {
  const { deps } = api;
  const now = () => Date.now();

  const status = pick('integrations.status');
  const result = pick('oauth.result');
  const starts = { google: pick('oauth.googleStart'), microsoft: pick('oauth.microsoftStart') };
  const callbacks = { google: pick('oauth.googleCallback'), microsoft: pick('oauth.microsoftCallback') };

  api.route(status, (c) => {
    const config = deps.oauth?.config ?? {};
    const ms = Boolean(config.microsoft);
    const google = Boolean(config.google);
    return c.json(
      {
        microsoft: {
          configured: ms,
          builtinApp: false as const,
          builtinAppShipped: false as const,
          personalAccounts: false as const,
          personalVia: null,
          workAccounts: false as const,
          workRedirect: ms,
          personalRedirect: false as const,
        },
        google: { configured: google, signIn: google, envRedirectUri: false as const },
      },
      200,
    );
  });

  // ── The clients in use, and the instance's own Microsoft app ──
  const ADMIN: RouteOptions = { guard: 'admin' };
  const NOBODY = { id: null, username: '' };

  api.route(pick('integrations.list'), (c) => c.json(deps.oauthSettings.view(), 200), ADMIN);

  api.route(
    pick('integrations.saveMicrosoft'),
    async (c, { body }) => {
      const out = await deps.oauthSettings.saveMicrosoft(body);
      if ('error' in out) return c.json(out, 400);
      deps.log.info({ by: c.get('userId') }, 'Microsoft app saved');
      await logAdminChange(deps, c, 'admin_microsoft_update', NOBODY, { detail: body.clientId });
      return c.json(out, 200);
    },
    ADMIN,
  );

  api.route(
    pick('integrations.deleteMicrosoft'),
    async (c) => {
      const out = await deps.oauthSettings.removeMicrosoft();
      deps.log.info({ by: c.get('userId') }, 'Microsoft app removed');
      await logAdminChange(deps, c, 'admin_microsoft_delete', NOBODY);
      return c.json(out, 200);
    },
    ADMIN,
  );

  api.route(result, (c) => {
    const session = c.get('session');
    // Locked: the outcome (addresses) waits for the unlock, as every /api read would.
    if (session.data.locked === true) return c.json({ error: 'Locked', locked: true }, 423);
    const value = (session.data.oauthResult as Outcome | undefined) ?? null;
    delete session.data.oauthResult;
    c.header('Cache-Control', 'no-store');
    return c.json({ result: value }, 200);
  });

  /** Back to the app with the outcome in the session and only a code in the URL. */
  function finish(c: Context<AppEnv>, from: From, outcome: Outcome | null): Response {
    const session = c.get('session');
    c.header('Cache-Control', 'no-store');
    c.header('Referrer-Policy', 'no-referrer');
    if (outcome && session.userId) session.data.oauthResult = outcome;
    const query = new URLSearchParams();
    if (outcome?.ok) query.set('oauth_success', outcome.provider);
    else query.set('oauth_error', outcome?.error ?? 'session');
    if (outcome && session.userId) query.set('oauth_result', '1');
    return c.redirect(`${back(from)}?${query}`, 302);
  }

  /** Stores who signed in as an account of the user, then connects it in the background. Throws nothing. */
  async function link(
    c: Context<AppEnv>,
    userId: string,
    signedIn: SignedIn,
    repairId: string | null,
  ): Promise<LinkResult | { ok: false; error: 'failed' }> {
    const { provider } = signedIn;
    let linked: LinkResult;
    try {
      if (!deps.oauth) return { ok: false, error: 'failed' };
      linked = await deps.oauth.store.link(userId, signedIn, repairId, MAX_ACCOUNTS_PER_USER);
    } catch (err) {
      deps.log.error({ provider, err }, 'OAuth sign-in failed');
      return { ok: false, error: 'failed' };
    }
    if (!linked.ok) return linked;
    const { accountId, email, created } = linked;
    deps.log.info({ provider, accountId, created }, 'OAuth account linked');
    // The engine connects in the background: a repaired account forgets its error and backoff first.
    void (created ? deps.engine.start(accountId) : deps.engine.reconnect(accountId))
      .then(async () => {
        if (deps.engine.health(accountId).connected)
          await deps.mailAccounts.store.setSyncError(accountId, null, null);
      })
      .catch(async (err: unknown) => {
        const detail = err instanceof Error ? err.message : String(err);
        deps.log.warn({ err, accountId }, 'OAuth account connection failed');
        const code = classifyAccountError(
          { oauth_provider: provider, email_address: email, oauth_tenant_id: signedIn.tenantId },
          detail,
          { oauth: { freshToken: true } },
        );
        await deps.mailAccounts.store.setSyncError(accountId, detail, code).catch(() => {});
      });
    // The address: proven by the sign-in itself when the provider hosts it, else by a code Plimail reads back.
    const address = rateLimitAddress(clientIp(c));
    const accept = c.req.header('accept-language');
    void deps.mailAccounts.store
      .find(userId, accountId)
      .then((account) => {
        if (!account) return;
        if (signedIn.addressProven) return addressVerifier(deps).markProven(account);
        addressVerifier(deps).startInBackground(account, address, accept);
      })
      .catch((err: unknown) => deps.log.warn({ err, accountId }, 'address verification not started'));
    return linked;
  }

  const startsLeft = (userId: string) =>
    deps.mailAccounts.rateLimiter.consume(`oauth-start:${userId}`, STARTS_PER_MINUTE, 60_000);

  // ── Sign-in with a code: the personal accounts of Microsoft ──

  /** Signed in and not locked, as the store has it now: the provider may have taken seconds to answer. */
  async function stillOpen(session: Session): Promise<boolean> {
    // A native app's session is its token: no screen lock, and nothing stored but the device.
    if (session.deviceId) {
      return (await checkDevice(deps.db, session.deviceId, now(), deps.config.deviceLifetimes)) !== null;
    }
    const stored = session.id ? await deps.sessions.get(session.id) : null;
    if (!stored || stored.data.userId !== session.userId || stored.data.locked === true) return false;
    return (await sessionUser(deps.users, new Session(session.id, stored.data))) !== null;
  }

  const ownerOf = (c: Context<AppEnv>): DeviceOwner => ({
    userId: c.get('userId'),
    sessionId: c.get('session').id ?? '',
  });
  const NO_CODE = { error: 'This code is no longer in use' };

  api.route(pick('oauth.deviceStart'), async (c, { body }) => {
    c.header('Cache-Control', 'no-store');
    const owner = ownerOf(c);
    const device = deps.oauth?.device;
    if (!deps.oauth || !device)
      return c.json({ error: 'This sign-in is not available on this server', code: 'not_configured' }, 409);
    const rate = startsLeft(owner.userId);
    if (rate.limited) {
      c.header('Retry-After', String(Math.max(1, Math.ceil(rate.resetMs / 1000))));
      return c.json({ error: 'Too many sign-ins, try again in a minute', code: 'limit' }, 429);
    }
    let accountId: string | null = null;
    if (body.accountId) {
      const owned = UUID_RE.test(body.accountId)
        ? await deps.oauth.store.owned(owner.userId, body.accountId)
        : null;
      if (owned?.oauth_provider !== 'microsoft')
        return c.json({ error: 'Account not found', code: 'account_not_found' }, 404);
      accountId = owned.id;
    }
    const code = await device.start(owner, accountId);
    if (!code) return c.json({ error: 'Microsoft did not answer', code: 'provider' }, 502);
    return c.json(code, 200);
  });

  api.route(pick('oauth.deviceCheck'), async (c, { params }) => {
    c.header('Cache-Control', 'no-store');
    const session = c.get('session');
    const owner = ownerOf(c);
    const state = await deps.oauth?.device?.check(
      owner,
      params.id,
      async (signedIn, accountId): Promise<DeviceOutcome> => {
        // Locked or signed out meanwhile: someone else may be at the keyboard. Nothing is linked.
        if (!(await stillOpen(session))) return { status: 'failed', error: 'locked' };
        const linked = await link(c, owner.userId, signedIn, accountId);
        if (linked.ok) {
          const { ok: _, ...account } = linked;
          return { status: 'done', ...account };
        }
        const { ok: _, ...refusal } = linked;
        return { status: 'failed', ...refusal };
      },
    );
    return state ? c.json(state, 200) : c.json(NO_CODE, 404);
  });

  api.route(pick('oauth.deviceCancel'), (c, { params }) =>
    deps.oauth?.device?.cancel(ownerOf(c), params.id)
      ? c.json({ ok: true as const }, 200)
      : c.json(NO_CODE, 404),
  );

  // ── Sign-in on the provider's page ──

  for (const provider of ['google', 'microsoft'] as const) {
    api.route(starts[provider], async (c, { query }) => {
      const session = c.get('session');
      const userId = c.get('userId');
      // A page of another site can open this address with the user's cookie (as in routes/mailTransfer.ts): no
      // sign-in the user did not ask for, nor one of their starts used up.
      if (['cross-site', 'same-site'].includes(c.req.header('sec-fetch-site') ?? '')) {
        c.header('Cache-Control', 'no-store');
        return c.redirect(back('settings'), 302);
      }
      const from: From = query.from ?? 'app';
      const fail = (error: ErrorCode) => finish(c, from, { ok: false, provider, error });
      const client = deps.oauth?.config[provider];
      if (!deps.oauth || !(client || (provider === 'microsoft' && deps.oauth.device)))
        return fail('not_configured');
      if (session.data.locked === true) return fail('locked');
      if (startsLeft(userId).limited) return fail('limit');
      let loginHint: string | null = null;
      let accountId: string | null = null;
      if (query.accountId !== undefined && query.accountId !== '') {
        const owned = UUID_RE.test(query.accountId)
          ? await deps.oauth.store.owned(userId, query.accountId)
          : null;
        if (!owned || owned.oauth_provider !== provider) return fail('account_not_found');
        if (signInMethod(deps.oauth, provider, owned.personalMicrosoft) === 'code') {
          c.header('Cache-Control', 'no-store');
          return c.redirect(codePage(owned.id), 302);
        }
        accountId = owned.id;
        loginHint = owned.email_address;
      } else if (query.email && EMAIL_HINT_RE.test(query.email.trim())) {
        // A new account: the address typed on the first screen, so the provider opens on it.
        loginHint = query.email.trim();
      }
      if (!client) return fail('not_configured');
      const secrets = newFlowSecrets();
      // A built-in app comes back through the relay: it must know where, before the browser leaves.
      if (client.relay && !(await deps.oauth.registerState(client, secrets.state))) return fail('provider');
      const t = now();
      const flows = flowsOf(session, t);
      const kept = Object.entries(flows)
        .sort(([, a], [, b]) => b.at - a.at)
        .slice(0, MAX_FLOWS - 1);
      storeFlows(session, {
        ...Object.fromEntries(kept),
        [secrets.state]: {
          provider,
          userId,
          verifier: secrets.verifier,
          nonce: secrets.nonce,
          accountId,
          loginHint,
          from,
          at: t,
        },
      });
      c.header('Cache-Control', 'no-store');
      c.header('Referrer-Policy', 'no-referrer');
      return c.redirect(authorizeUrl(client, secrets, loginHint ?? undefined), 302);
    });

    api.route(callbacks[provider], async (c, { query }) => {
      const session = c.get('session');
      const t = now();
      const flows = flowsOf(session, t);
      const state = query.state;
      const flow = state && Object.hasOwn(flows, state) ? flows[state] : undefined;
      // One use: the flow leaves the session before anything else, whatever happens next.
      if (state && flow) delete flows[state];
      storeFlows(session, { ...flows });
      const user = await sessionUser(deps.users, session);
      if (!user) return finish(c, 'app', null);
      if (!flow || flow.provider !== provider || flow.userId !== user.id) {
        return finish(c, 'app', { ok: false, provider, error: 'state' });
      }
      const fail = (error: ErrorCode, extra: Partial<Outcome> = {}) =>
        finish(c, flow.from, { ok: false, provider, error, ...extra } as Outcome);
      // Locked since the start (idle lock): someone else may be at the keyboard. Nothing is linked.
      if (session.data.locked === true) return fail('locked');
      if (query.error) {
        deps.log.info({ provider, error: query.error.slice(0, 64) }, 'OAuth sign-in not granted');
        return fail(query.error === 'access_denied' ? 'denied' : 'provider');
      }
      const client = deps.oauth?.config[provider];
      if (!deps.oauth || !client) return fail('not_configured');
      if (!query.code) return fail('provider');

      let signedIn: SignedIn;
      try {
        signedIn = await deps.oauth.exchange(client, query.code, flow.verifier, flow.nonce);
      } catch (err) {
        if (err instanceof SignInError) {
          deps.log.warn({ provider, code: err.code, err: scrubEmails(err.message) }, 'OAuth sign-in refused');
          return fail(err.code);
        }
        deps.log.error({ provider, err }, 'OAuth sign-in failed');
        return fail('failed');
      }
      // Again: the exchange took a while, and the session may have been locked or ended meanwhile.
      if (!(await stillOpen(session))) return fail('locked');
      const linked = await link(c, user.id, signedIn, flow.accountId);
      if (!linked.ok) {
        return linked.error === 'wrong_account'
          ? fail('wrong_account', { signedInAs: linked.signedInAs, expected: linked.expected })
          : fail(linked.error);
      }
      return finish(c, flow.from, {
        ok: true,
        provider,
        accountId: linked.accountId,
        email: linked.email,
        created: linked.created,
      });
    });
  }
}
