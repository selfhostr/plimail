// Personal API tokens: Settings > Security lists, creates and revokes them with the browser session; a script
// sends one as `Authorization: Bearer plm_...` to the few routes its scopes open. Behaviour, the allowlist and
// the scopes: specs/api/api-tokens.md.
import { z } from 'zod';
import { ErrorBody, lineText, OkBody } from '../common.ts';
import { defineRoutes } from '../route.ts';

const SPEC = 'specs/api/api-tokens.md';

/** What a token may do. Each opens a fixed list of routes (specs/api/api-tokens.md#scopes). */
export const API_TOKEN_SCOPES = ['mail:read', 'mail:organize', 'mail:send'] as const;
export const ApiTokenScope = z.enum(API_TOKEN_SCOPES);

/** Lifetimes a new token may be given, in days. Every token expires. */
export const API_TOKEN_EXPIRY_DAYS = [7, 30, 90, 365] as const;
/** Tokens a user may hold, expired ones included, until they revoke one. */
export const API_TOKEN_MAX = 20;
export const API_TOKEN_NAME_MAX = 60;

/**
 * What confirms a new token: the password, the current two-factor code, or nothing yet (`totpSetup`: the
 * server requires two-factor and the user has no authenticator; `oidc`: the account signs in through single
 * sign-on only, which cannot confirm a token in this version).
 */
export const ApiTokenReauth = z.enum(['password', 'totp', 'totpSetup', 'oidc']);

/** One token as its owner sees it. The token itself is never in it: only its hash is stored. */
export const ApiToken = z.object({
  id: z.uuid(),
  name: z.string(),
  scopes: z.array(ApiTokenScope),
  createdAt: z.string(),
  expiresAt: z.string(),
  lastUsedAt: z.string().nullable(),
  lastUsedIp: z.string().nullable(),
  expired: z.boolean(),
});

/** `apiTokens.list`: the switch of the instance, what confirms a new token, the choices, and the tokens. */
export const ApiTokenList = z.object({
  enabled: z.boolean(),
  reauth: ApiTokenReauth,
  expiryChoices: z.array(z.number().int()),
  maxTokens: z.number().int(),
  tokens: z.array(ApiToken),
});

export const CreateApiTokenBody = z.object({
  name: lineText(API_TOKEN_NAME_MAX).min(1),
  scopes: z.array(ApiTokenScope).min(1).max(API_TOKEN_SCOPES.length),
  /** One of `API_TOKEN_EXPIRY_DAYS`. */
  expiresInDays: z.number().int(),
  /** When `reauth` is `password`. */
  password: z.string().max(1024).optional(),
  /** When `reauth` is `totp`. */
  totpCode: z.string().max(32).optional(),
});

/** `token` is shown once: it cannot be read again. */
export const CreatedApiToken = z.object({ token: z.string(), apiToken: ApiToken });

/**
 * A refusal of `apiTokens.create`. `code` tells the cases apart (none on a malformed body); `reauth` says what
 * confirms a token when that was the problem.
 */
export const ApiTokenRefusal = ErrorBody.extend({
  code: z.string().optional(),
  reauth: ApiTokenReauth.optional(),
});

/** `apiTokens.self`: the token that authenticated the request. */
export const ApiTokenSelf = z.object({
  id: z.uuid(),
  name: z.string(),
  scopes: z.array(ApiTokenScope),
  createdAt: z.string(),
  expiresAt: z.string(),
  username: z.string(),
});

export const apiTokensRoutes = defineRoutes([
  {
    id: 'apiTokens.self',
    method: 'GET',
    path: '/api/api-tokens/self',
    // No session: only an API token reaches it (401 otherwise).
    auth: 'none',
    responses: { 200: ApiTokenSelf, 401: ErrorBody },
    spec: `${SPEC}#apitokensself`,
  },
  {
    id: 'apiTokens.list',
    method: 'GET',
    path: '/api/api-tokens',
    auth: 'session',
    responses: { 200: ApiTokenList, 401: ErrorBody },
    spec: `${SPEC}#apitokenslist`,
  },
  {
    id: 'apiTokens.create',
    method: 'POST',
    path: '/api/api-tokens',
    auth: 'session',
    body: CreateApiTokenBody,
    responses: {
      201: CreatedApiToken,
      400: ApiTokenRefusal,
      401: ErrorBody,
      403: ApiTokenRefusal,
      409: ApiTokenRefusal,
      429: ApiTokenRefusal,
    },
    spec: `${SPEC}#apitokenscreate`,
  },
  {
    id: 'apiTokens.revoke',
    method: 'DELETE',
    path: '/api/api-tokens/:id',
    auth: 'session',
    params: z.object({ id: z.string() }),
    responses: { 200: OkBody, 401: ErrorBody, 404: ErrorBody },
    spec: `${SPEC}#apitokensrevoke`,
  },
]);
