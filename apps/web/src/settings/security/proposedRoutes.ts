// Routes that Réglages > Sécurité needs and the contract does not have yet. Proposed shapes, beside the
// routes of `auth.ts` (same `ErrorBody`, `OkBody`, session auth). The UI shows « Pas encore disponible »
// when the server answers 404.
import { CodedErrorBody, defineRoutes, ErrorBody, OkBody, ReauthErrorBody } from '@plimail/contract';
import { z } from 'zod';

const Session = z.object({
  id: z.string(),
  current: z.boolean(),
  createdAt: z.string(),
  lastSeenAt: z.string(),
  ip: z.string().nullable(),
  userAgent: z.string().nullable(),
});

export const proposedRoutes = defineRoutes([
  {
    // Same route as the contract's `passkeys.registrationOptions`, but `options` keeps every key: the
    // contract's schema only lists `challenge`, so the client would strip `rp`, `user`, `pubKeyCredParams`…
    // that the browser needs. Drop this copy once the contract schema is loose.
    id: 'passkeys.registrationOptions',
    method: 'POST',
    path: '/api/passkeys/registration/options',
    auth: 'session',
    body: z.object({ password: z.string() }),
    responses: {
      200: z.object({ options: z.looseObject({ challenge: z.string() }) }),
      400: ReauthErrorBody,
      401: ErrorBody,
      403: CodedErrorBody,
      404: ErrorBody,
      409: CodedErrorBody,
      429: ReauthErrorBody,
    },
    spec: 'specs/api/auth.md#passkeysregistrationoptions',
  },
  {
    id: 'totp.recoveryCodes',
    method: 'POST',
    path: '/api/totp/recovery-codes',
    auth: 'session',
    body: z.object({ password: z.string() }),
    responses: {
      200: z.object({ codes: z.array(z.string()) }),
      400: ErrorBody,
      401: ErrorBody,
      403: ErrorBody,
      404: ErrorBody,
      429: ErrorBody,
    },
    spec: 'specs/api/auth.md#totprecoverycodes',
  },
  {
    id: 'auth.sessions',
    method: 'GET',
    path: '/api/auth/sessions',
    auth: 'session',
    responses: { 200: z.object({ sessions: z.array(Session) }), 401: ErrorBody, 404: ErrorBody },
    spec: 'specs/api/auth.md#authsessions',
  },
  {
    id: 'auth.revokeSession',
    method: 'DELETE',
    path: '/api/auth/sessions/:id',
    auth: 'session',
    params: z.object({ id: z.string() }),
    responses: { 200: OkBody, 400: ErrorBody, 401: ErrorBody, 404: ErrorBody },
    spec: 'specs/api/auth.md#authrevokesession',
  },
  {
    id: 'auth.revokeOtherSessions',
    method: 'POST',
    path: '/api/auth/sessions/revoke-others',
    auth: 'session',
    responses: { 200: z.object({ ok: z.literal(true), revoked: z.number() }), 401: ErrorBody },
    spec: 'specs/api/auth.md#authrevokeothersessions',
  },
]);

export const [
  fullPasskeyOptionsRoute,
  recoveryCodesRoute,
  sessionsRoute,
  revokeSessionRoute,
  revokeOthersRoute,
] = proposedRoutes;
