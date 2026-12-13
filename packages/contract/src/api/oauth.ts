import { z } from 'zod';
import { ErrorBody } from '../common.ts';
import { defineRoutes } from '../route.ts';

// Linking a Google or Microsoft mail account with OAuth (authorization code flow with PKCE):
// specs/api/oauth.md. The start and callback routes are browser navigations that answer 302; how the
// sign-in ended is kept in the session and read once with `oauth.result`.

export const OAuthProvider = z.enum(['google', 'microsoft']);

/**
 * `GET /api/integrations/status`: which provider sign-ins this server offers. The old shape is kept;
 * only `configured` (and `google.signIn`, the same value) can be true here.
 */
export const IntegrationsStatus = z.object({
  microsoft: z.object({
    configured: z.boolean(),
    builtinApp: z.literal(false),
    builtinAppShipped: z.literal(false),
    personalAccounts: z.literal(false),
    personalVia: z.string().nullable().describe('Always `null`.'),
    workAccounts: z.literal(false),
    workRedirect: z.boolean(),
    personalRedirect: z.literal(false),
  }),
  google: z.object({
    configured: z.boolean(),
    signIn: z.boolean(),
    envRedirectUri: z.literal(false),
  }),
});

/** Where a provider's client comes from: the admin page, the environment (`GOOGLE_CLIENT_ID`...), or nowhere. */
export const OAuthClientSource = z.enum(['settings', 'environment', 'none']);

/** One provider on the admin page. The secret itself is never sent back: only whether one is stored. */
export const OAuthClientSettings = z.object({
  clientId: z.string().nullable(),
  secretSet: z.boolean(),
  source: OAuthClientSource,
  /** The sign-in is offered: a client (Google: and its secret) and an APP_URL that can carry it. */
  configured: z.boolean(),
  /** What to register at the provider: `<origin of APP_URL>/oauth/<provider>/callback`; null without a usable APP_URL. */
  redirectUri: z.string().nullable(),
  /** The scopes the sign-in asks for, to grant on the provider's side. */
  scopes: z.array(z.string()),
});

/** `GET /api/integrations`, and the answer of a save or a removal. Admin only. */
export const IntegrationsSettings = z.object({
  google: OAuthClientSettings,
  microsoft: OAuthClientSettings.extend({ tenantId: z.string() }),
});

export const IntegrationsProviderParams = z.object({ provider: OAuthProvider });

/**
 * `POST /api/integrations/:provider`. `clientSecret`: a string replaces the stored one, absent keeps it, null
 * removes it (Microsoft only: a public client). `tenantId`: Microsoft only, default `common`.
 */
export const IntegrationsSaveBody = z.object({
  clientId: z.string().max(512),
  clientSecret: z.string().max(2048).nullable().optional(),
  tenantId: z.string().max(128).optional(),
});

/** A refused save: `client_id`, `secret_required` (Google), `tenant`. */
export const IntegrationsSaveError = ErrorBody.extend({ code: z.string().optional() });

/** Query of the start routes. `accountId`: sign in again to repair that account (reauth). */
export const OAuthStartQuery = z.object({
  accountId: z.string().max(64).optional(),
  /** The user the page shows (multi-session): the start is refused when the browser switched to another. */
  user: z.string().max(64).optional(),
  /** Where the browser comes back to: Réglages > Comptes, or the app root (first run, banners). */
  from: z.enum(['settings', 'app']).optional(),
});

/** Query of the callbacks, as the provider sends it. Every field is checked by the route itself. */
export const OAuthCallbackQuery = z.object({
  code: z.string().max(4096).optional(),
  state: z.string().max(256).optional(),
  error: z.string().max(256).optional(),
  error_description: z.string().max(4096).optional(),
});

/** Why a sign-in did not link an account (the `oauth_error` of the redirect and of `oauth.result`). */
export const OAuthErrorCode = z.enum([
  'not_configured',
  'user_switched',
  'locked',
  'account_not_found',
  'session',
  'state',
  'denied',
  'provider',
  'exchange',
  'identity',
  'no_refresh_token',
  'scope',
  'wrong_account',
  'exists',
  'limit',
  'failed',
]);

export const OAuthSignInOutcome = z.union([
  z.object({
    ok: z.literal(true),
    provider: OAuthProvider,
    accountId: z.string(),
    email: z.string(),
    /** False when an existing account of this user was signed in again. */
    created: z.boolean(),
  }),
  z.object({
    ok: z.literal(false),
    provider: OAuthProvider,
    error: OAuthErrorCode,
    /** `wrong_account`: the address signed in at the provider, and the one the repaired account has. */
    signedInAs: z.string().optional(),
    expected: z.string().optional(),
  }),
]);

/** `GET /oauth/result`: the outcome of the last sign-in of this session, once (then null). */
export const OAuthSignInResult = z.object({ result: OAuthSignInOutcome.nullable() });

/** A 302: no body to validate. */
export const OAuthRedirect = z.undefined();

export const oauthRoutes = defineRoutes([
  {
    id: 'integrations.status',
    method: 'GET',
    path: '/api/integrations/status',
    auth: 'session',
    responses: { 401: ErrorBody, 200: IntegrationsStatus },
    spec: 'specs/api/oauth.md#integrationsstatus',
  },
  {
    id: 'integrations.list',
    method: 'GET',
    path: '/api/integrations',
    auth: 'session',
    responses: { 401: ErrorBody, 403: ErrorBody, 200: IntegrationsSettings },
    spec: 'specs/api/oauth.md#integrationslist',
  },
  {
    id: 'integrations.save',
    method: 'POST',
    path: '/api/integrations/:provider',
    auth: 'session',
    params: IntegrationsProviderParams,
    body: IntegrationsSaveBody,
    responses: { 400: IntegrationsSaveError, 401: ErrorBody, 403: ErrorBody, 200: IntegrationsSettings },
    spec: 'specs/api/oauth.md#integrationssave',
  },
  {
    id: 'integrations.delete',
    method: 'DELETE',
    path: '/api/integrations/:provider',
    auth: 'session',
    params: IntegrationsProviderParams,
    responses: { 400: ErrorBody, 401: ErrorBody, 403: ErrorBody, 200: IntegrationsSettings },
    spec: 'specs/api/oauth.md#integrationsdelete',
  },
  {
    id: 'oauth.result',
    method: 'GET',
    path: '/oauth/result',
    auth: 'session',
    responses: { 401: ErrorBody, 423: ErrorBody, 200: OAuthSignInResult },
    spec: 'specs/api/oauth.md#oauthresult',
  },
  {
    id: 'oauth.microsoftStart',
    method: 'GET',
    path: '/oauth/microsoft',
    auth: 'session',
    query: OAuthStartQuery,
    responses: { 401: ErrorBody, 302: OAuthRedirect },
    spec: 'specs/api/oauth.md#oauthmicrosoftstart',
  },
  {
    id: 'oauth.googleStart',
    method: 'GET',
    path: '/oauth/google',
    auth: 'session',
    query: OAuthStartQuery,
    responses: { 401: ErrorBody, 302: OAuthRedirect },
    spec: 'specs/api/oauth.md#oauthgooglestart',
  },
  {
    id: 'oauth.microsoftCallback',
    method: 'GET',
    path: '/oauth/microsoft/callback',
    auth: 'none',
    query: OAuthCallbackQuery,
    responses: { 302: OAuthRedirect },
    spec: 'specs/api/oauth.md#oauthmicrosoftcallback',
  },
  {
    id: 'oauth.googleCallback',
    method: 'GET',
    path: '/oauth/google/callback',
    auth: 'none',
    query: OAuthCallbackQuery,
    responses: { 302: OAuthRedirect },
    spec: 'specs/api/oauth.md#oauthgooglecallback',
  },
]);
