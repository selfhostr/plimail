// Routes of V1.1 and removed features that the frontend still calls: specs/api/v1-1-empty.md. Every route
// of `v11EmptyRoutes` answers the smallest thing the frontend accepts, stores nothing and never fails:
// reads are empty, writes are `404 { error, code: "not_available" }`, with the exceptions listed below.
// The two PGP routes V1 really implements (`pgp.kdf`, `pgp.verifyPassword`) live in routes/pgp.ts.
import { type RouteContract, v11EmptyRoutes } from '@plimail/contract';
import type { Context } from 'hono';
import type { AppEnv } from '../env.ts';
import type { Api, RouteHandler } from '../route.ts';
import { PGP_IMPLEMENTED_IDS } from './pgp.ts';

export const NOT_AVAILABLE = { error: 'Not available in this version', code: 'not_available' } as const;

const OAUTH_REDIRECT = '/?oauth_error=not_available';
const OIDC_REDIRECT = '/login?oidc_error=Single%20sign-on%20is%20not%20available';

const MICROSOFT_OFF = {
  configured: false,
  builtinApp: false,
  builtinAppShipped: false,
  personalAccounts: false,
  personalVia: null,
  workAccounts: false,
  workRedirect: false,
  personalRedirect: false,
};

type Answer = (c: Context<AppEnv>, body: unknown) => Response;

const json =
  (value: unknown): Answer =>
  (c) =>
    c.json(value as never, 200);

const redirect =
  (to: string): Answer =>
  (c) =>
    c.redirect(to, 302);

/** Routes that are not the default `404 not_available`, by contract id. */
const SPECIAL: Record<string, Answer> = {
  'categories.listSources': json({ sources: [], builtinSets: [] }),
  'pgp.listKeys': json({ keys: [] }),
  'pgp.listKeyring': json({ keys: [] }),
  'pgp.lookup': (c, body) => {
    // One entry per requested address, as sent and lowercased: never `error: true`.
    const results: Record<string, { source: null; keys: [] }> = {};
    for (const email of (body as { emails: string[] }).emails) {
      results[email] = { source: null, keys: [] };
      results[email.toLowerCase()] = { source: null, keys: [] };
    }
    return c.json({ results }, 200);
  },
  'contactGroups.list': json({ groups: [] }),
  'contactGroups.suggest': json({ groups: [] }),
  'apiTokens.self': (c) => c.json({ error: 'This endpoint needs an API token' }, 401),
  'apiTokens.list': json({
    enabled: false,
    reauth: 'password',
    expiryChoices: [],
    maxTokens: 20,
    tokens: [],
  }),
  'apiTokens.create': (c) => c.json({ error: 'API tokens are turned off on this server' }, 403),
  'integrations.list': json({}),
  'integrations.status': json({
    microsoft: MICROSOFT_OFF,
    google: { configured: false, signIn: false, envRedirectUri: false },
  }),
  'oauth.result': json({ result: null }),
  'oauth.microsoftStart': redirect(OAUTH_REDIRECT),
  'oauth.googleStart': redirect(OAUTH_REDIRECT),
  'oauth.microsoftCallback': redirect(OAUTH_REDIRECT),
  'oauth.googleCallback': redirect(OAUTH_REDIRECT),
  'oidc.start': redirect(OIDC_REDIRECT),
  'oidc.callback': redirect(OIDC_REDIRECT),
  // 409, not 404: the browser reads it as "a key for this address exists elsewhere" and stops generating keys.
  'pgp.addKey': (c) => c.json(NOT_AVAILABLE, 409),
  // The only AI route that answers 200: every AI control reads `enabled`.
  'ai.status': json({
    enabled: false,
    provider: null,
    features: { compose: false, summarize: false },
    reconnectRequired: false,
  }),
};

/** Admin only, like the real route (old `requireAdmin`): a signed-in non-admin gets 403. */
const ADMIN = new Set([
  'integrations.list',
  'integrations.save',
  'integrations.delete',
  'integrations.setMicrosoftBuiltinApp',
  'ai.adminGetConfig',
  'ai.adminSaveConfig',
  'ai.adminDeleteConfig',
  'ai.adminTest',
  'ai.adminOpenrouterModels',
  'ai.codexStart',
  'ai.codexPoll',
  'ai.codexStatus',
  'ai.codexCancel',
  'ai.codexDisconnect',
  'backup.download',
]);

/** The old `pgp.lookup` answer to a body without up to 50 strings of at most 320 characters in `emails`. */
const lookupInvalid = (c: Context<AppEnv>) =>
  c.json({ error: 'emails must be an array of at most 50 addresses' }, 400);

/**
 * Registers every route of `v11EmptyRoutes` except `skip` (default: the PGP routes V1 implements).
 * Pass the ids another module registers, e.g. the OIDC redirects, to avoid the double registration error.
 */
export function registerV11EmptyRoutes(api: Api, skip: ReadonlySet<string> = PGP_IMPLEMENTED_IDS): void {
  for (const contract of v11EmptyRoutes as readonly RouteContract[]) {
    if (skip.has(contract.id)) continue;
    const special = SPECIAL[contract.id];
    const answer: Answer = special ?? ((c) => c.json(NOT_AVAILABLE, 404));
    const handler: RouteHandler<RouteContract> = (c, input) => answer(c, input.body);
    api.route(contract, handler, {
      ...(ADMIN.has(contract.id) ? { guard: 'admin' as const } : {}),
      // The fixed answer reads no body: an upload or a malformed body gets it too.
      ...(special ? {} : { rawBody: true }),
      ...(contract.id === 'pgp.lookup' ? { onInvalid: lookupInvalid } : {}),
    });
  }
}
