import { z } from 'zod';
import { ErrorBody } from '../common.ts';
import { defineRoutes } from '../route.ts';

// Routes of V1.1 and removed features that the frontend still calls (rules and the block list are
// implemented: `rules.ts`). Each answers the smallest thing the
// frontend accepts: reads are empty, writes are refused with `V11NotAvailable`. See
// `specs/api/v1-1-empty.md` for who calls what and what the screen does with the answer.

/** The refusal of a write to a feature that is not in this version. */
export const V11NotAvailable = ErrorBody.extend({ code: z.literal('not_available') });

/** `[]`: a list screen maps over it, so it must be an array and nothing else. */
export const V11EmptyList = z.array(z.unknown()).length(0);

/** `{}`: a config map with nothing configured. */
export const V11EmptyObject = z.object({}).strict();

/** A 302 or an empty 404: no body to validate. */
export const V11Redirect = z.undefined();
export const V11EmptyBody = z.undefined();

export const CategorySources = z.object({
  sources: V11EmptyList,
  builtinSets: V11EmptyList,
});

/** Sieve status of an account with no filter support. `reason` falls back to "unreachable" text in the front. */
export const SieveUnsupported = z.object({
  supported: z.literal(false),
  reason: z.string(),
});

/** `GET /api/pgp/keys` and `GET /api/pgp/keyring`. */
export const PgpKeys = z.object({ keys: V11EmptyList });

/** Stable per-user salt: base64 of at least 16 bytes. */
export const PgpKdf = z.object({
  salt: z
    .string()
    .regex(/^[A-Za-z0-9+/]+={0,2}$/)
    .min(22),
});

export const PgpVerifyPasswordBody = z.object({ password: z.string().min(1).max(1024) });
/** The login limiter refused the attempt; `Retry-After` carries the seconds. */
export const PgpRateLimited = ErrorBody.extend({ code: z.literal('rate_limited') });
export const PgpVerifyPassword = z.object({ ok: z.boolean(), hasPassword: z.boolean() });

export const PgpLookupBody = z.object({
  emails: z.array(z.string().max(320)).max(50),
  local: z.literal(true).optional(),
});

/** One entry per requested address, none of them with a key. Never `error: true`. */
export const PgpLookup = z.object({
  results: z.record(z.string(), z.object({ source: z.null(), keys: V11EmptyList })),
});

/** `GET /api/contact-groups` and `/suggest`. */
export const ContactGroupsEmpty = z.object({ groups: V11EmptyList });

export const ApiTokensDisabled = z.object({
  enabled: z.literal(false),
  reauth: z.enum(['password', 'totp', 'totpSetup', 'oidc']),
  expiryChoices: z.array(z.number()).length(0),
  maxTokens: z.number(),
  tokens: V11EmptyList,
});

export const IntegrationsStatusOff = z.object({
  microsoft: z.object({
    configured: z.literal(false),
    builtinApp: z.literal(false),
    builtinAppShipped: z.literal(false),
    personalAccounts: z.literal(false),
    personalVia: z.null(),
    workAccounts: z.literal(false),
    workRedirect: z.literal(false),
    personalRedirect: z.literal(false),
  }),
  google: z.object({
    configured: z.literal(false),
    signIn: z.literal(false),
    envRedirectUri: z.literal(false),
  }),
});

/** `GET /oauth/result` with no pending sign-in outcome. */
export const OauthResult = z.object({ result: z.null() });

/** The only AI route that answers 200: every AI control in the front reads `enabled`. */
export const AiStatusOff = z.object({
  enabled: z.literal(false),
  provider: z.string().nullable(),
  features: z.object({ compose: z.literal(false), summarize: z.literal(false) }),
  reconnectRequired: z.literal(false),
});

export const v11EmptyRoutes = defineRoutes([
  {
    id: 'categories.listSources',
    method: 'GET',
    path: '/api/categories/sources',
    auth: 'session',
    responses: { 401: ErrorBody, 200: CategorySources },
    spec: 'specs/api/v1-1-empty.md#categorieslistsources',
  },
  {
    id: 'categories.addSource',
    method: 'POST',
    path: '/api/categories/sources',
    auth: 'session',
    responses: { 401: ErrorBody, 404: V11NotAvailable },
    spec: 'specs/api/v1-1-empty.md#categoriesaddsource',
  },
  {
    id: 'categories.toggleSource',
    method: 'PATCH',
    path: '/api/categories/sources/:id',
    auth: 'session',
    responses: { 401: ErrorBody, 404: V11NotAvailable },
    spec: 'specs/api/v1-1-empty.md#categoriestogglesource',
  },
  {
    id: 'categories.deleteSource',
    method: 'DELETE',
    path: '/api/categories/sources/:id',
    auth: 'session',
    responses: { 401: ErrorBody, 404: V11NotAvailable },
    spec: 'specs/api/v1-1-empty.md#categoriesdeletesource',
  },
  {
    id: 'categories.refreshSource',
    method: 'POST',
    path: '/api/categories/sources/:id/refresh',
    auth: 'session',
    responses: { 401: ErrorBody, 404: V11NotAvailable },
    spec: 'specs/api/v1-1-empty.md#categoriesrefreshsource',
  },
  {
    id: 'categories.recategorize',
    method: 'POST',
    path: '/api/categories/recategorize/:accountId',
    auth: 'session',
    responses: { 401: ErrorBody, 404: V11NotAvailable },
    spec: 'specs/api/v1-1-empty.md#categoriesrecategorize',
  },
  {
    id: 'categories.aiClassify',
    method: 'POST',
    path: '/api/categories/ai-classify/:messageId',
    auth: 'session',
    responses: { 401: ErrorBody, 404: V11NotAvailable },
    spec: 'specs/api/v1-1-empty.md#categoriesaiclassify',
  },
  {
    id: 'sieve.status',
    method: 'GET',
    path: '/api/sieve/:accountId',
    auth: 'session',
    responses: { 401: ErrorBody, 200: SieveUnsupported },
    spec: 'specs/api/v1-1-empty.md#sievestatus',
  },
  {
    id: 'sieve.getScript',
    method: 'GET',
    path: '/api/sieve/:accountId/scripts/:name',
    auth: 'session',
    responses: { 401: ErrorBody, 404: V11NotAvailable },
    spec: 'specs/api/v1-1-empty.md#sievegetscript',
  },
  {
    id: 'sieve.check',
    method: 'POST',
    path: '/api/sieve/:accountId/check',
    auth: 'session',
    responses: { 401: ErrorBody, 404: V11NotAvailable },
    spec: 'specs/api/v1-1-empty.md#sievecheck',
  },
  {
    id: 'sieve.saveRules',
    method: 'PUT',
    path: '/api/sieve/:accountId/rules',
    auth: 'session',
    responses: { 401: ErrorBody, 404: V11NotAvailable },
    spec: 'specs/api/v1-1-empty.md#sievesaverules',
  },
  {
    id: 'sieve.saveVacation',
    method: 'PUT',
    path: '/api/sieve/:accountId/vacation',
    auth: 'session',
    responses: { 401: ErrorBody, 404: V11NotAvailable },
    spec: 'specs/api/v1-1-empty.md#sievesavevacation',
  },
  {
    id: 'sieve.saveScript',
    method: 'PUT',
    path: '/api/sieve/:accountId/scripts/:name',
    auth: 'session',
    responses: { 401: ErrorBody, 404: V11NotAvailable },
    spec: 'specs/api/v1-1-empty.md#sievesavescript',
  },
  {
    id: 'sieve.setActive',
    method: 'POST',
    path: '/api/sieve/:accountId/active',
    auth: 'session',
    responses: { 401: ErrorBody, 404: V11NotAvailable },
    spec: 'specs/api/v1-1-empty.md#sievesetactive',
  },
  {
    id: 'pgp.listKeys',
    method: 'GET',
    path: '/api/pgp/keys',
    auth: 'session',
    responses: { 401: ErrorBody, 200: PgpKeys },
    spec: 'specs/api/v1-1-empty.md#pgplistkeys',
  },
  {
    id: 'pgp.addKey',
    method: 'POST',
    path: '/api/pgp/keys',
    auth: 'session',
    responses: { 401: ErrorBody, 409: V11NotAvailable },
    spec: 'specs/api/v1-1-empty.md#pgpaddkey',
  },
  {
    id: 'pgp.setProtection',
    method: 'PUT',
    path: '/api/pgp/keys/protection',
    auth: 'session',
    responses: { 401: ErrorBody, 404: V11NotAvailable },
    spec: 'specs/api/v1-1-empty.md#pgpsetprotection',
  },
  {
    id: 'pgp.markStale',
    method: 'PATCH',
    path: '/api/pgp/keys/:id',
    auth: 'session',
    responses: { 401: ErrorBody, 404: V11NotAvailable },
    spec: 'specs/api/v1-1-empty.md#pgpmarkstale',
  },
  {
    id: 'pgp.removeKey',
    method: 'DELETE',
    path: '/api/pgp/keys/:id',
    auth: 'session',
    responses: { 401: ErrorBody, 404: V11NotAvailable },
    spec: 'specs/api/v1-1-empty.md#pgpremovekey',
  },
  {
    id: 'pgp.kdf',
    method: 'GET',
    path: '/api/pgp/kdf',
    auth: 'session',
    responses: { 401: ErrorBody, 200: PgpKdf },
    spec: 'specs/api/v1-1-empty.md#pgpkdf',
  },
  {
    id: 'pgp.verifyPassword',
    method: 'POST',
    path: '/api/pgp/verify-password',
    auth: 'session',
    body: PgpVerifyPasswordBody,
    responses: { 400: ErrorBody, 401: ErrorBody, 429: PgpRateLimited, 200: PgpVerifyPassword },
    spec: 'specs/api/v1-1-empty.md#pgpverifypassword',
  },
  {
    id: 'pgp.listKeyring',
    method: 'GET',
    path: '/api/pgp/keyring',
    auth: 'session',
    responses: { 401: ErrorBody, 200: PgpKeys },
    spec: 'specs/api/v1-1-empty.md#pgplistkeyring',
  },
  {
    id: 'pgp.addToKeyring',
    method: 'POST',
    path: '/api/pgp/keyring',
    auth: 'session',
    responses: { 401: ErrorBody, 404: V11NotAvailable },
    spec: 'specs/api/v1-1-empty.md#pgpaddtokeyring',
  },
  {
    id: 'pgp.setVerified',
    method: 'PATCH',
    path: '/api/pgp/keyring/:fingerprint',
    auth: 'session',
    responses: { 401: ErrorBody, 404: V11NotAvailable },
    spec: 'specs/api/v1-1-empty.md#pgpsetverified',
  },
  {
    id: 'pgp.removeFromKeyring',
    method: 'DELETE',
    path: '/api/pgp/keyring/:fingerprint',
    auth: 'session',
    responses: { 401: ErrorBody, 404: V11NotAvailable },
    spec: 'specs/api/v1-1-empty.md#pgpremovefromkeyring',
  },
  {
    id: 'pgp.lookup',
    method: 'POST',
    path: '/api/pgp/lookup',
    auth: 'session',
    body: PgpLookupBody,
    responses: { 401: ErrorBody, 200: PgpLookup },
    spec: 'specs/api/v1-1-empty.md#pgplookup',
  },
  {
    id: 'contactGroups.list',
    method: 'GET',
    path: '/api/contact-groups',
    auth: 'session',
    responses: { 401: ErrorBody, 200: ContactGroupsEmpty },
    spec: 'specs/api/v1-1-empty.md#contactgroupslist',
  },
  {
    id: 'contactGroups.suggest',
    method: 'GET',
    path: '/api/contact-groups/suggest',
    auth: 'session',
    responses: { 401: ErrorBody, 200: ContactGroupsEmpty },
    spec: 'specs/api/v1-1-empty.md#contactgroupssuggest',
  },
  {
    id: 'contactGroups.get',
    method: 'GET',
    path: '/api/contact-groups/:id',
    auth: 'session',
    responses: { 401: ErrorBody, 404: V11NotAvailable },
    spec: 'specs/api/v1-1-empty.md#contactgroupsget',
  },
  {
    id: 'contactGroups.create',
    method: 'POST',
    path: '/api/contact-groups',
    auth: 'session',
    responses: { 401: ErrorBody, 404: V11NotAvailable },
    spec: 'specs/api/v1-1-empty.md#contactgroupscreate',
  },
  {
    id: 'contactGroups.rename',
    method: 'PATCH',
    path: '/api/contact-groups/:id',
    auth: 'session',
    responses: { 401: ErrorBody, 404: V11NotAvailable },
    spec: 'specs/api/v1-1-empty.md#contactgroupsrename',
  },
  {
    id: 'contactGroups.delete',
    method: 'DELETE',
    path: '/api/contact-groups/:id',
    auth: 'session',
    responses: { 401: ErrorBody, 404: V11NotAvailable },
    spec: 'specs/api/v1-1-empty.md#contactgroupsdelete',
  },
  {
    id: 'contactGroups.addMembers',
    method: 'POST',
    path: '/api/contact-groups/:id/members',
    auth: 'session',
    responses: { 401: ErrorBody, 404: V11NotAvailable },
    spec: 'specs/api/v1-1-empty.md#contactgroupsaddmembers',
  },
  {
    id: 'contactGroups.removeMember',
    method: 'DELETE',
    path: '/api/contact-groups/:id/members/:contactId',
    auth: 'session',
    responses: { 401: ErrorBody, 404: V11NotAvailable },
    spec: 'specs/api/v1-1-empty.md#contactgroupsremovemember',
  },
  {
    id: 'apiTokens.self',
    method: 'GET',
    path: '/api/api-tokens/self',
    auth: 'none',
    responses: { 401: ErrorBody },
    spec: 'specs/api/v1-1-empty.md#apitokensself',
  },
  {
    id: 'apiTokens.list',
    method: 'GET',
    path: '/api/api-tokens',
    auth: 'session',
    responses: { 401: ErrorBody, 200: ApiTokensDisabled },
    spec: 'specs/api/v1-1-empty.md#apitokenslist',
  },
  {
    id: 'apiTokens.create',
    method: 'POST',
    path: '/api/api-tokens',
    auth: 'session',
    responses: { 401: ErrorBody, 403: ErrorBody },
    spec: 'specs/api/v1-1-empty.md#apitokenscreate',
  },
  {
    id: 'apiTokens.revoke',
    method: 'DELETE',
    path: '/api/api-tokens/:id',
    auth: 'session',
    responses: { 401: ErrorBody, 404: V11NotAvailable },
    spec: 'specs/api/v1-1-empty.md#apitokensrevoke',
  },
  {
    id: 'integrations.list',
    method: 'GET',
    path: '/api/integrations',
    auth: 'session',
    responses: { 401: ErrorBody, 200: V11EmptyObject },
    spec: 'specs/api/v1-1-empty.md#integrationslist',
  },
  {
    id: 'integrations.status',
    method: 'GET',
    path: '/api/integrations/status',
    auth: 'session',
    responses: { 401: ErrorBody, 200: IntegrationsStatusOff },
    spec: 'specs/api/v1-1-empty.md#integrationsstatus',
  },
  {
    id: 'integrations.save',
    method: 'POST',
    path: '/api/integrations/:provider',
    auth: 'session',
    responses: { 401: ErrorBody, 404: V11NotAvailable },
    spec: 'specs/api/v1-1-empty.md#integrationssave',
  },
  {
    id: 'integrations.delete',
    method: 'DELETE',
    path: '/api/integrations/:provider',
    auth: 'session',
    responses: { 401: ErrorBody, 404: V11NotAvailable },
    spec: 'specs/api/v1-1-empty.md#integrationsdelete',
  },
  {
    id: 'integrations.setMicrosoftBuiltinApp',
    method: 'PUT',
    path: '/api/integrations/microsoft/builtin-app',
    auth: 'session',
    responses: { 401: ErrorBody, 404: V11NotAvailable },
    spec: 'specs/api/v1-1-empty.md#integrationssetmicrosoftbuiltinapp',
  },
  {
    id: 'oauth.result',
    method: 'GET',
    path: '/oauth/result',
    auth: 'session',
    responses: { 401: ErrorBody, 200: OauthResult },
    spec: 'specs/api/v1-1-empty.md#oauthresult',
  },
  {
    id: 'oauth.microsoftStart',
    method: 'GET',
    path: '/oauth/microsoft',
    auth: 'session',
    responses: { 401: ErrorBody, 302: V11Redirect },
    spec: 'specs/api/v1-1-empty.md#oauthmicrosoftstart',
  },
  {
    id: 'oauth.googleStart',
    method: 'GET',
    path: '/oauth/google',
    auth: 'session',
    responses: { 401: ErrorBody, 302: V11Redirect },
    spec: 'specs/api/v1-1-empty.md#oauthgooglestart',
  },
  {
    id: 'oauth.microsoftCallback',
    method: 'GET',
    path: '/oauth/microsoft/callback',
    auth: 'session',
    responses: { 401: ErrorBody, 302: V11Redirect },
    spec: 'specs/api/v1-1-empty.md#oauthmicrosoftcallback',
  },
  {
    id: 'oauth.googleCallback',
    method: 'GET',
    path: '/oauth/google/callback',
    auth: 'session',
    responses: { 401: ErrorBody, 302: V11Redirect },
    spec: 'specs/api/v1-1-empty.md#oauthgooglecallback',
  },
  {
    id: 'oidc.start',
    method: 'GET',
    path: '/auth/oidc/:slug/start',
    auth: 'none',
    responses: { 302: V11Redirect },
    spec: 'specs/api/v1-1-empty.md#oidcstart',
  },
  {
    id: 'oidc.callback',
    method: 'GET',
    path: '/auth/oidc/:slug/callback',
    auth: 'none',
    responses: { 302: V11Redirect },
    spec: 'specs/api/v1-1-empty.md#oidccallback',
  },
  {
    id: 'oauth.microsoftDeviceStart',
    method: 'POST',
    path: '/oauth/microsoft/device',
    auth: 'session',
    responses: { 401: ErrorBody, 404: V11NotAvailable },
    spec: 'specs/api/v1-1-empty.md#oauthmicrosoftdevicestart',
  },
  {
    id: 'oauth.microsoftDevicePoll',
    method: 'GET',
    path: '/oauth/microsoft/device/poll',
    auth: 'session',
    responses: { 401: ErrorBody, 404: V11NotAvailable },
    spec: 'specs/api/v1-1-empty.md#oauthmicrosoftdevicepoll',
  },
  {
    id: 'senderFavicons.get',
    method: 'GET',
    path: '/api/sender-favicons/:domain',
    auth: 'session',
    responses: { 401: ErrorBody, 404: V11EmptyBody },
    spec: 'specs/api/v1-1-empty.md#senderfaviconsget',
  },
  {
    id: 'mailTransfer.export',
    method: 'GET',
    path: '/api/mail-transfer/export',
    auth: 'session',
    responses: { 401: ErrorBody, 404: V11NotAvailable },
    spec: 'specs/api/v1-1-empty.md#mailtransferexport',
  },
  {
    id: 'mailTransfer.exportSelection',
    method: 'POST',
    path: '/api/mail-transfer/export-selection',
    auth: 'session',
    responses: { 401: ErrorBody, 404: V11NotAvailable },
    spec: 'specs/api/v1-1-empty.md#mailtransferexportselection',
  },
  {
    id: 'mailTransfer.import',
    method: 'POST',
    path: '/api/mail-transfer/import',
    auth: 'session',
    responses: { 401: ErrorBody, 404: V11NotAvailable },
    spec: 'specs/api/v1-1-empty.md#mailtransferimport',
  },
  {
    id: 'ai.status',
    method: 'GET',
    path: '/api/ai/status',
    auth: 'session',
    responses: { 401: ErrorBody, 200: AiStatusOff },
    spec: 'specs/api/v1-1-empty.md#aistatus',
  },
  {
    id: 'ai.adminGetConfig',
    method: 'GET',
    path: '/api/admin/ai',
    auth: 'session',
    responses: { 401: ErrorBody, 404: V11NotAvailable },
    spec: 'specs/api/v1-1-empty.md#aiadmingetconfig',
  },
  {
    id: 'ai.adminSaveConfig',
    method: 'PATCH',
    path: '/api/admin/ai',
    auth: 'session',
    responses: { 401: ErrorBody, 404: V11NotAvailable },
    spec: 'specs/api/v1-1-empty.md#aiadminsaveconfig',
  },
  {
    id: 'ai.adminDeleteConfig',
    method: 'DELETE',
    path: '/api/admin/ai',
    auth: 'session',
    responses: { 401: ErrorBody, 404: V11NotAvailable },
    spec: 'specs/api/v1-1-empty.md#aiadmindeleteconfig',
  },
  {
    id: 'ai.adminTest',
    method: 'POST',
    path: '/api/admin/ai/test',
    auth: 'session',
    responses: { 401: ErrorBody, 404: V11NotAvailable },
    spec: 'specs/api/v1-1-empty.md#aiadmintest',
  },
  {
    id: 'ai.adminOpenrouterModels',
    method: 'GET',
    path: '/api/admin/ai/openrouter/models',
    auth: 'session',
    responses: { 401: ErrorBody, 404: V11NotAvailable },
    spec: 'specs/api/v1-1-empty.md#aiadminopenroutermodels',
  },
  {
    id: 'ai.codexStart',
    method: 'POST',
    path: '/api/admin/ai/codex/device',
    auth: 'session',
    responses: { 401: ErrorBody, 404: V11NotAvailable },
    spec: 'specs/api/v1-1-empty.md#aicodexstart',
  },
  {
    id: 'ai.codexPoll',
    method: 'POST',
    path: '/api/admin/ai/codex/device/poll',
    auth: 'session',
    responses: { 401: ErrorBody, 404: V11NotAvailable },
    spec: 'specs/api/v1-1-empty.md#aicodexpoll',
  },
  {
    id: 'ai.codexStatus',
    method: 'GET',
    path: '/api/admin/ai/codex/status',
    auth: 'session',
    responses: { 401: ErrorBody, 404: V11NotAvailable },
    spec: 'specs/api/v1-1-empty.md#aicodexstatus',
  },
  {
    id: 'ai.codexCancel',
    method: 'DELETE',
    path: '/api/admin/ai/codex/device',
    auth: 'session',
    responses: { 401: ErrorBody, 404: V11NotAvailable },
    spec: 'specs/api/v1-1-empty.md#aicodexcancel',
  },
  {
    id: 'ai.codexDisconnect',
    method: 'DELETE',
    path: '/api/admin/ai/codex',
    auth: 'session',
    responses: { 401: ErrorBody, 404: V11NotAvailable },
    spec: 'specs/api/v1-1-empty.md#aicodexdisconnect',
  },
  {
    id: 'ai.chat',
    method: 'POST',
    path: '/api/ai/chat',
    auth: 'session',
    responses: { 401: ErrorBody, 404: V11NotAvailable },
    spec: 'specs/api/v1-1-empty.md#aichat',
  },
  {
    id: 'ai.translateMessage',
    method: 'POST',
    path: '/api/ai/messages/:id/translate',
    auth: 'session',
    responses: { 401: ErrorBody, 404: V11NotAvailable },
    spec: 'specs/api/v1-1-empty.md#aitranslatemessage',
  },
  {
    id: 'ai.scamCheck',
    method: 'POST',
    path: '/api/ai/messages/:id/scam-check',
    auth: 'session',
    responses: { 401: ErrorBody, 404: V11NotAvailable },
    spec: 'specs/api/v1-1-empty.md#aiscamcheck',
  },
  {
    id: 'ai.writingStyleGet',
    method: 'GET',
    path: '/api/ai/writing-style',
    auth: 'session',
    responses: { 401: ErrorBody, 404: V11NotAvailable },
    spec: 'specs/api/v1-1-empty.md#aiwritingstyleget',
  },
  {
    id: 'ai.writingStylePut',
    method: 'PUT',
    path: '/api/ai/writing-style',
    auth: 'session',
    responses: { 401: ErrorBody, 404: V11NotAvailable },
    spec: 'specs/api/v1-1-empty.md#aiwritingstyleput',
  },
  {
    id: 'ai.writingStyleLearn',
    method: 'POST',
    path: '/api/ai/writing-style/learn',
    auth: 'session',
    responses: { 401: ErrorBody, 404: V11NotAvailable },
    spec: 'specs/api/v1-1-empty.md#aiwritingstylelearn',
  },
  {
    id: 'secureMessages.list',
    method: 'GET',
    path: '/api/secure-messages',
    auth: 'session',
    responses: { 401: ErrorBody, 404: V11NotAvailable },
    spec: 'specs/api/v1-1-empty.md#securemessageslist',
  },
  {
    id: 'secureMessages.get',
    method: 'GET',
    path: '/api/secure-messages/:id',
    auth: 'session',
    responses: { 401: ErrorBody, 404: V11NotAvailable },
    spec: 'specs/api/v1-1-empty.md#securemessagesget',
  },
  {
    id: 'secureMessages.create',
    method: 'POST',
    path: '/api/secure-messages',
    auth: 'session',
    responses: { 401: ErrorBody, 404: V11NotAvailable },
    spec: 'specs/api/v1-1-empty.md#securemessagescreate',
  },
  {
    id: 'secureMessages.markRead',
    method: 'POST',
    path: '/api/secure-messages/:id/read',
    auth: 'session',
    responses: { 401: ErrorBody, 404: V11NotAvailable },
    spec: 'specs/api/v1-1-empty.md#securemessagesmarkread',
  },
  {
    id: 'secureMessages.revoke',
    method: 'POST',
    path: '/api/secure-messages/:id/revoke',
    auth: 'session',
    responses: { 401: ErrorBody, 404: V11NotAvailable },
    spec: 'specs/api/v1-1-empty.md#securemessagesrevoke',
  },
  {
    id: 'secureMessages.remove',
    method: 'DELETE',
    path: '/api/secure-messages/:id',
    auth: 'session',
    responses: { 401: ErrorBody, 404: V11NotAvailable },
    spec: 'specs/api/v1-1-empty.md#securemessagesremove',
  },
  {
    id: 'secureMessages.publicMeta',
    method: 'GET',
    path: '/api/s/:token/meta',
    auth: 'none',
    responses: { 404: V11NotAvailable },
    spec: 'specs/api/v1-1-empty.md#securemessagespublicmeta',
  },
  {
    id: 'secureMessages.publicOpen',
    method: 'POST',
    path: '/api/s/:token/open',
    auth: 'none',
    responses: { 404: V11NotAvailable },
    spec: 'specs/api/v1-1-empty.md#securemessagespublicopen',
  },
  {
    id: 'secureMessages.publicReply',
    method: 'POST',
    path: '/api/s/:token/reply',
    auth: 'none',
    responses: { 404: V11NotAvailable },
    spec: 'specs/api/v1-1-empty.md#securemessagespublicreply',
  },
  {
    id: 'diagnostics.report',
    method: 'POST',
    path: '/api/diagnostics/report',
    auth: 'session',
    responses: { 401: ErrorBody, 404: V11NotAvailable },
    spec: 'specs/api/v1-1-empty.md#diagnosticsreport',
  },
  {
    id: 'backup.download',
    method: 'GET',
    path: '/api/admin/backup',
    auth: 'session',
    responses: { 401: ErrorBody, 404: V11NotAvailable },
    spec: 'specs/api/v1-1-empty.md#backupdownload',
  },
]);
