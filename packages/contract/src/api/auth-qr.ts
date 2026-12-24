import { z } from 'zod';
import { CodedErrorBody, ErrorBody, OkBody } from '../common.ts';
import { defineRoutes } from '../route.ts';
import { AuthUser, LockedBody } from './auth.ts';

// QR sign-in (specs/api/auth.md#qr-sign-in): A pairs a phone from a signed-in browser, B signs a browser in
// from a signed-in phone. Codes, ids and challenges are 32 random bytes in base64url; completion needs the
// verifier of the challenge (RFC 7636, S256 only).

const SPEC = 'specs/api/auth.md';

/** 32 random bytes in base64url: a pairing code, a pairing id, a sign-in request id, an S256 challenge. */
export const QrRandom = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
/** RFC 7636 verifier: 43 to 128 unreserved characters. */
export const QrCodeVerifier = z.string().regex(/^[A-Za-z0-9._~-]{43,128}$/);
/** Seconds a long-poll may wait, 0 to 25. */
export const QrWait = z.number().int().min(0).max(25);

const IdParams = z.object({ id: z.string() });
const Iso = z.string();

/** Who asks to be signed in: what the approval screen shows. */
export const QrRequester = z.object({
  ip: z.string().nullable(),
  /** Null while the server has no IP location database (V1) and for private addresses. */
  location: z.object({ city: z.string().nullable(), country: z.string().nullable() }).nullable(),
  browser: z.string().nullable(),
  os: z.string().nullable(),
  /** Raw, as reported by the requesting device (format and control characters removed): never the main line. */
  userAgent: z.string().nullable(),
  /** The requester's address is the approver's (IPv6 on its /64). False deserves a warning. */
  sameNetwork: z.boolean(),
});

export const QrDevicePlatform = z.enum(['android', 'ios', 'other']);

/**
 * A device signed in with a device token: the `Device` of `auth.listDevices` (specs/api/auth.md#device-tokens),
 * repeated here until the device token routes are on main.
 */
export const QrPairedDevice = z.object({
  id: z.uuid(),
  name: z.string(),
  platform: z.string(),
  createdAt: Iso,
  lastUsedAt: Iso.nullable(),
  lastIp: z.string().nullable(),
  current: z.boolean(),
});

export const QrPairingStatus = z.enum(['waiting', 'claimed', 'approved', 'completed', 'denied', 'expired']);

/** Flow A as the browser that shows the QR sees it. */
export const QrPairing = z.object({
  id: QrRandom,
  status: QrPairingStatus,
  reason: z.enum(['denied', 'contested', 'too_many_attempts', 'replaced', 'signed_out']).nullable(),
  createdAt: Iso,
  expiresAt: Iso,
  device: z
    .object({ name: z.string(), platform: QrDevicePlatform, claimedAt: Iso, requester: QrRequester })
    .nullable(),
});

/**
 * `auth.qrPairCreate`: the current password, unless the session signed in with a credential in the last
 * 10 minutes (`reauth_required` otherwise). A device token outlives the session that creates it.
 */
export const QrPairCreateBody = z.object({ currentPassword: z.string().optional() });

export const QrPairCreated = z.object({
  id: QrRandom,
  code: QrRandom,
  qrPayload: z.string(),
  expiresAt: Iso,
  expiresIn: z.number().int(),
});

export const QrPairClaimBody = z.object({
  code: z.string(),
  codeChallenge: z.string(),
  codeChallengeMethod: z.literal('S256').optional(),
  deviceName: z.string(),
  platform: QrDevicePlatform,
});

export const QrPairExchangeBody = z.object({
  id: z.string(),
  codeVerifier: z.string(),
  wait: QrWait.optional(),
});

/** The phone's token, shown once. */
export const QrPairCompleted = z.object({
  status: z.literal('completed'),
  token: z.string(),
  /**
   * When the token stops being accepted unless `auth.deviceRefresh` swaps it before (ISO 8601), as
   * `auth.deviceLogin`. Always sent by this server; optional so that an app still decodes an older server.
   */
  expiresAt: Iso.optional(),
  device: QrPairedDevice,
  user: AuthUser,
});

export const QrLoginCreateBody = z.object({
  codeChallenge: z.string(),
  codeChallengeMethod: z.literal('S256').optional(),
});

export const QrLoginCreated = z.object({
  id: QrRandom,
  qrPayload: z.string(),
  expiresAt: Iso,
  expiresIn: z.number().int(),
});

export const QrLoginPollBody = z.object({ codeVerifier: z.string(), wait: QrWait.optional() });

/** Flow B as the approving device sees it after a scan. */
export const QrLoginRequest = z.object({
  id: QrRandom,
  status: z.literal('scanned'),
  createdAt: Iso,
  expiresAt: Iso,
  requester: QrRequester,
  /** The user has a lock PIN: `auth.qrLoginApprove` needs it. */
  pinRequired: z.boolean(),
});

export const authQrRoutes = defineRoutes([
  {
    id: 'auth.qrPairCreate',
    method: 'POST',
    path: '/api/auth/qr/pairings',
    auth: 'session',
    body: QrPairCreateBody,
    responses: {
      200: QrPairCreated,
      400: ErrorBody,
      401: ErrorBody,
      403: CodedErrorBody,
      409: CodedErrorBody,
      423: LockedBody,
      429: ErrorBody,
      503: CodedErrorBody,
    },
    spec: `${SPEC}#authqrpaircreate`,
  },
  {
    id: 'auth.qrPairStatus',
    method: 'GET',
    path: '/api/auth/qr/pairings/:id',
    auth: 'session',
    params: IdParams,
    query: z.object({ wait: z.string().optional(), after: z.string().optional() }),
    responses: { 200: QrPairing, 400: ErrorBody, 401: ErrorBody, 404: ErrorBody, 423: LockedBody },
    spec: `${SPEC}#authqrpairstatus`,
  },
  {
    id: 'auth.qrPairClaim',
    method: 'POST',
    path: '/api/auth/qr/pairings/claim',
    auth: 'none',
    body: QrPairClaimBody,
    responses: {
      200: z.object({
        id: QrRandom,
        status: z.literal('claimed'),
        expiresAt: Iso,
        expiresIn: z.number().int(),
      }),
      400: ErrorBody,
      404: CodedErrorBody,
      429: ErrorBody,
    },
    spec: `${SPEC}#authqrpairclaim`,
  },
  {
    id: 'auth.qrPairApprove',
    method: 'POST',
    path: '/api/auth/qr/pairings/:id/approve',
    auth: 'session',
    params: IdParams,
    responses: {
      200: OkBody,
      401: ErrorBody,
      403: CodedErrorBody,
      404: ErrorBody,
      409: CodedErrorBody,
      423: LockedBody,
    },
    spec: `${SPEC}#authqrpairapprove`,
  },
  {
    id: 'auth.qrPairDeny',
    method: 'POST',
    path: '/api/auth/qr/pairings/:id/deny',
    auth: 'session',
    params: IdParams,
    responses: { 200: OkBody, 401: ErrorBody, 404: ErrorBody, 409: CodedErrorBody, 423: LockedBody },
    spec: `${SPEC}#authqrpairdeny`,
  },
  {
    id: 'auth.qrPairExchange',
    method: 'POST',
    path: '/api/auth/qr/pairings/exchange',
    auth: 'none',
    body: QrPairExchangeBody,
    responses: {
      200: z.union([z.object({ status: z.literal('claimed'), expiresAt: Iso }), QrPairCompleted]),
      400: ErrorBody,
      403: CodedErrorBody,
      404: CodedErrorBody,
      409: CodedErrorBody,
      429: ErrorBody,
    },
    spec: `${SPEC}#authqrpairexchange`,
  },
  {
    id: 'auth.qrLoginCreate',
    method: 'POST',
    path: '/api/auth/qr/logins',
    auth: 'none',
    body: QrLoginCreateBody,
    responses: { 200: QrLoginCreated, 400: ErrorBody, 429: ErrorBody, 503: CodedErrorBody },
    spec: `${SPEC}#authqrlogincreate`,
  },
  {
    id: 'auth.qrLoginPoll',
    method: 'POST',
    path: '/api/auth/qr/logins/:id/poll',
    auth: 'none',
    params: IdParams,
    body: QrLoginPollBody,
    responses: {
      200: z.union([
        z.object({ status: z.enum(['waiting', 'scanned']), expiresAt: Iso }),
        z.object({ status: z.literal('approved'), user: AuthUser }),
      ]),
      400: ErrorBody,
      403: CodedErrorBody,
      404: CodedErrorBody,
      429: ErrorBody,
    },
    spec: `${SPEC}#authqrloginpoll`,
  },
  {
    id: 'auth.qrLoginScan',
    method: 'POST',
    path: '/api/auth/qr/logins/:id/scan',
    auth: 'session',
    params: IdParams,
    responses: { 200: QrLoginRequest, 401: ErrorBody, 404: ErrorBody, 423: LockedBody, 429: ErrorBody },
    spec: `${SPEC}#authqrloginscan`,
  },
  {
    id: 'auth.qrLoginApprove',
    method: 'POST',
    path: '/api/auth/qr/logins/:id/approve',
    auth: 'session',
    params: IdParams,
    body: z.object({ pin: z.string().optional(), password: z.string().optional() }),
    responses: {
      200: OkBody,
      401: ErrorBody,
      403: CodedErrorBody,
      404: ErrorBody,
      409: CodedErrorBody,
      423: LockedBody,
      429: ErrorBody,
    },
    spec: `${SPEC}#authqrloginapprove`,
  },
  {
    id: 'auth.qrLoginDeny',
    method: 'POST',
    path: '/api/auth/qr/logins/:id/deny',
    auth: 'session',
    params: IdParams,
    responses: { 200: OkBody, 401: ErrorBody, 404: ErrorBody, 409: CodedErrorBody, 423: LockedBody },
    spec: `${SPEC}#authqrlogindeny`,
  },
]);
