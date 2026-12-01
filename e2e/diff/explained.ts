// Differences between the old and the new backend that are known and wanted. The G2 gate
// (docs/PLAN.md) passes when every difference of `pnpm diff:g2` matches one of these rules.
//
// Each rule says why, and stays as narrow as it can: a route (key `GET /api/accounts`, contract id
// `accounts.list`, or case title), and when possible the path, the kind and the values. A rule that
// explains nothing any more is listed at the end of the report: remove it.
//
// Kinds: status, content-type, missing-call, extra-call, missing-key, extra-key, null-vs-absent, type,
// value, length (src/types.ts). Paths: `response.accounts[].category`, `request.query.limit`,
// `frame.folders[].path`; `*` is one segment, `**` any number.
import { v11EmptyRoutes } from '@plimail/contract';
import type { Rule } from './src/allowlist.ts';

const v11 = v11EmptyRoutes.map((r) => r.id);

export const explained: readonly Rule[] = [
  // ---- Scope of V1 (docs/PLAN.md) ------------------------------------------------------------
  {
    route: v11,
    reason:
      'V1.1-empty: sieve, categories, PGP, contact groups, API tokens, integrations, OAuth answer empty (never 500); ai, secure messages, diagnostics are removed',
  },
  {
    route: 'rules.run',
    kind: 'status',
    new: 503,
    reason: 'rules run needs the rules engine of #87, not wired into main.ts yet (503 rules_unavailable)',
  },
  {
    route: 'WS receive rules_run_complete',
    kind: 'missing-call',
    reason: 'no rules run until the rules engine of #87 is wired (see rules.run)',
  },
  {
    route: '*',
    path: ['response.**.category', 'response.**.category_*'],
    new: (v) => v === null || v === undefined,
    reason: 'V1.1-empty: no categories in V1, a message has `category: null`',
  },
  {
    route: '*',
    path: ['response.**.pgp', 'response.**.pgp_*', 'response.**.pgpStatus', 'response.**.encrypted'],
    new: (v) => v === null || v === undefined || v === false,
    reason: 'V1.1-empty: no PGP in V1, `pgp` is null and nothing is encrypted',
  },

  {
    route: ['admin.backup*'],
    kind: 'status',
    new: 404,
    reason: 'V1.1-empty: no backup or restore in V1, the four backup routes answer 404 (#71)',
  },
  {
    route: 'admin.*OidcProvider*',
    reason: 'V1.1-empty: no SSO provider in V1, the admin OIDC routes answer `[]`, 400 or 404 (#71)',
  },
  {
    route: 'oidc.linkConfirm*',
    kind: 'status',
    new: 400,
    reason: 'V1 has no SSO: there is never a pending identity to link (specs/api/auth.md)',
  },
  {
    route: 'oidc.identities',
    path: ['response.reauth', 'response.oidc'],
    kind: 'missing-key',
    reason:
      'V1 has no SSO: `{ identities: [] }` without `reauth`/`oidc`, which the frontend reads with `?? null` (specs/api/auth.md)',
  },

  // ---- What the backend is --------------------------------------------------------------------
  {
    route: 'system.update',
    path: ['response.current', 'response.url'],
    kind: 'value',
    reason: 'another program: its own version and release page (specs/api/system.md#systemupdate)',
  },
  {
    route: 'system.update',
    path: ['response.latest', 'response.updateAvailable'],
    new: (v) => v === null || v === false,
    reason:
      'no release check has run on a throwaway stack: `latest` stays null (specs/api/system.md#systemupdate)',
  },

  {
    route: 'system.version*',
    path: ['response.version', 'response.sha'],
    kind: 'value',
    reason: 'another program: its own version and commit',
  },
  {
    route: 'system.health*',
    path: 'response.accounts',
    kind: 'extra-key',
    reason:
      'the new health check also lists each account (connected, IDLE running, mode): AGENTS.md asks that IDLE be asserted; extra keys do not bother the frontend',
  },
  {
    route: 'passkeys.registrationOptions*',
    path: 'response.options.user.id',
    kind: 'value',
    reason: 'a random WebAuthn user handle, different on every call',
  },
  {
    route: 'passkeys.registrationOptions*',
    path: ['response.options.pubKeyCredParams', 'response.options.pubKeyCredParams[].alg'],
    kind: ['length', 'value'],
    reason:
      'the WebAuthn library of the new backend offers one more algorithm (ML-DSA, -48) in its own order; the browser picks one it supports either way',
  },

  // ---- Test environment -------------------------------------------------------------------------
  {
    route: 'admin.getAuthEvents*',
    path: 'response.events[].ip',
    kind: 'value',
    reason:
      'the old backend runs in Docker and sees the bridge gateway, the new one runs on the host and sees ::1',
  },

  // ---- Errors ---------------------------------------------------------------------------------
  {
    route: '*',
    kind: 'status',
    legacy: 500,
    new: 400,
    reason: 'bad input is a 400 in the new backend; the old one let it reach the database and answered 500',
  },
];
