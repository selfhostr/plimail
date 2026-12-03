import { z } from 'zod';
import { CodedErrorBody, ErrorBody, OkBody } from '../common.ts';
import { defineRoutes } from '../route.ts';

const SPEC = 'specs/api/pgp.md';

export const PgpProtection = z.enum(['passphrase', 'login']);

/**
 * One of the user's own OpenPGP keys. `armoredPrivate` is the private key as OpenPGP.js leaves it,
 * encrypted with its passphrase (the server refuses to store anything else); the passphrase itself never
 * reaches the server.
 */
export const PgpOwnKey = z.object({
  id: z.string(),
  accountId: z.string().nullable(),
  fingerprint: z.string(),
  emails: z.array(z.string()),
  userIds: z.array(z.string()),
  algorithm: z.number().nullable(),
  keyCreatedAt: z.string().nullable(),
  createdAt: z.string(),
  armoredPublic: z.string(),
  armoredPrivate: z.string(),
  protection: PgpProtection,
  auto: z.boolean(),
  stale: z.boolean(),
});

export const PgpOwnKeys = z.object({ keys: z.array(PgpOwnKey) });

/** A key of the keyring: a correspondent's public key. */
export const PgpKeyringEntry = z.object({
  id: z.string(),
  email: z.string(),
  fingerprint: z.string(),
  armored: z.string(),
  source: z.enum(['manual', 'wkd', 'autocrypt', 'attachment']),
  verified: z.boolean(),
  firstSeen: z.string(),
  lastSeen: z.string(),
  auto: z.boolean(),
});

export const PgpKeyringList = z.object({ keys: z.array(PgpKeyringEntry) });

/** The refusals of the key routes: `code` says which (`unprotected_key`, `invalid_key`, `no_email`, `duplicate`...). */
export const PgpErrorBody = ErrorBody.extend({ code: z.string().optional() });

export const PgpAddKeyBody = z.object({
  armoredPrivate: z.string().max(512 * 1024),
  /** Ignored when sent: the public key is always derived from the private one. */
  armoredPublic: z
    .string()
    .max(512 * 1024)
    .optional(),
  accountId: z.string().nullish(),
  protection: PgpProtection.optional(),
  auto: z.boolean().optional(),
});

export const PgpSetProtectionBody = z.object({
  keys: z
    .array(
      z.object({ id: z.string(), armoredPrivate: z.string().max(512 * 1024), protection: PgpProtection }),
    )
    .min(1)
    .max(50),
});

export const PgpKeyIdParams = z.object({ id: z.string() });

/** `stale`: a `login` key the current password no longer opens. `accountId`: the account the key belongs to, null for none. */
export const PgpPatchKeyBody = z.object({
  stale: z.boolean().optional(),
  accountId: z.string().nullable().optional(),
});

export const PgpFingerprintParams = z.object({ fingerprint: z.string() });

export const PgpAddToKeyringBody = z.object({
  armored: z.string().max(512 * 1024),
  source: z.enum(['manual', 'wkd', 'autocrypt', 'attachment']).optional(),
  email: z.string().nullish(),
  explicit: z.boolean().optional(),
});

export const PgpSetVerifiedBody = z.object({ verified: z.boolean() });

export const PgpLookupRequest = z.object({
  emails: z.array(z.string().max(320)).max(50),
  /** Only `true` means "do not ask a directory": any other value is ignored. */
  local: z.unknown().optional(),
});

export const PgpLookupKey = z.object({
  fingerprint: z.string(),
  armored: z.string(),
  source: z.string(),
  verified: z.boolean(),
});

export const PgpLookupResult = z.object({
  results: z.record(
    z.string(),
    z.object({
      source: z.enum(['own', 'keyring', 'wkd']).nullable(),
      keys: z.array(PgpLookupKey),
      error: z.boolean().optional(),
    }),
  ),
});

export const PgpTooManyLookups = CodedErrorBody.extend({ code: z.literal('rate_limited') });

export const pgpRoutes = defineRoutes([
  {
    id: 'pgp.listKeys',
    method: 'GET',
    path: '/api/pgp/keys',
    auth: 'session',
    responses: { 401: ErrorBody, 200: PgpOwnKeys },
    spec: `${SPEC}#pgplistkeys`,
  },
  {
    id: 'pgp.addKey',
    method: 'POST',
    path: '/api/pgp/keys',
    auth: 'session',
    body: PgpAddKeyBody,
    responses: {
      400: PgpErrorBody,
      401: ErrorBody,
      404: PgpErrorBody,
      409: PgpErrorBody,
      201: z.object({ key: PgpOwnKey }),
    },
    spec: `${SPEC}#pgpaddkey`,
  },
  {
    id: 'pgp.setProtection',
    method: 'PUT',
    path: '/api/pgp/keys/protection',
    auth: 'session',
    body: PgpSetProtectionBody,
    responses: {
      400: PgpErrorBody,
      401: ErrorBody,
      404: PgpErrorBody,
      200: z.object({ updated: z.number() }),
    },
    spec: `${SPEC}#pgpsetprotection`,
  },
  {
    id: 'pgp.patchKey',
    method: 'PATCH',
    path: '/api/pgp/keys/:id',
    auth: 'session',
    params: PgpKeyIdParams,
    body: PgpPatchKeyBody,
    responses: { 400: PgpErrorBody, 401: ErrorBody, 404: PgpErrorBody, 200: OkBody },
    spec: `${SPEC}#pgppatchkey`,
  },
  {
    id: 'pgp.removeKey',
    method: 'DELETE',
    path: '/api/pgp/keys/:id',
    auth: 'session',
    params: PgpKeyIdParams,
    responses: { 401: ErrorBody, 404: ErrorBody, 200: OkBody },
    spec: `${SPEC}#pgpremovekey`,
  },
  {
    id: 'pgp.listKeyring',
    method: 'GET',
    path: '/api/pgp/keyring',
    auth: 'session',
    responses: { 401: ErrorBody, 200: PgpKeyringList },
    spec: `${SPEC}#pgplistkeyring`,
  },
  {
    id: 'pgp.addToKeyring',
    method: 'POST',
    path: '/api/pgp/keyring',
    auth: 'session',
    body: PgpAddToKeyringBody,
    responses: { 400: PgpErrorBody, 401: ErrorBody, 201: z.object({ added: z.array(PgpKeyringEntry) }) },
    spec: `${SPEC}#pgpaddtokeyring`,
  },
  {
    id: 'pgp.setVerified',
    method: 'PATCH',
    path: '/api/pgp/keyring/:fingerprint',
    auth: 'session',
    params: PgpFingerprintParams,
    body: PgpSetVerifiedBody,
    responses: { 400: PgpErrorBody, 401: ErrorBody, 404: ErrorBody, 200: OkBody },
    spec: `${SPEC}#pgpsetverified`,
  },
  {
    id: 'pgp.removeFromKeyring',
    method: 'DELETE',
    path: '/api/pgp/keyring/:fingerprint',
    auth: 'session',
    params: PgpFingerprintParams,
    responses: { 401: ErrorBody, 404: ErrorBody, 200: OkBody },
    spec: `${SPEC}#pgpremovefromkeyring`,
  },
  {
    id: 'pgp.lookup',
    method: 'POST',
    path: '/api/pgp/lookup',
    auth: 'session',
    body: PgpLookupRequest,
    responses: { 400: PgpErrorBody, 401: ErrorBody, 429: PgpTooManyLookups, 200: PgpLookupResult },
    spec: `${SPEC}#pgplookup`,
  },
]);
