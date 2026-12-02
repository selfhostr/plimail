// The `sieve.*` routes of PR #156 (`rox/api-sieve`): server filters and the out-of-office reply over
// ManageSieve. This branch's contract only has the empty V1.1 version of them, so this is a copy of #156's
// `packages/contract/src/api/sieve.ts` with the same ids, paths and schemas. Once #156 is merged, DELETE THIS
// FILE and use `route('sieve.…')` from `@plimail/client` (the helper `sieveRoute` below is the only thing
// the section imports from here besides the types).
import { defineRoutes, ErrorBody } from '@plimail/contract';
import { z } from 'zod';

const SPEC = 'specs/api/sieve.md';

/** The script Plimail writes its rules and reply into. The frontend has the same constant. */
export const PLIMAIL_SIEVE_SCRIPT = 'plimail';

export const SieveRuleField = z.enum(['from', 'subject', 'recipient']);
export const SieveRuleAction = z.enum(['move', 'markRead', 'delete', 'redirect']);

/** One rule of the Server filters screen: one "contains" condition and one action. */
export const SieveRule = z.object({
  field: SieveRuleField,
  contains: z.string(),
  action: SieveRuleAction,
  /** `move` only: the mailbox path. */
  folder: z.string().optional(),
  /** `redirect` only: the address. */
  address: z.string().optional(),
});

/** The out-of-office reply. One that is off keeps its text. Dates are `YYYY-MM-DD`, inclusive. */
export const SieveVacation = z.object({
  enabled: z.boolean(),
  subject: z.string(),
  body: z.string(),
  start: z.string().nullable(),
  end: z.string().nullable(),
  days: z.number().int(),
  addresses: z.array(z.string()),
});

export const SieveScriptInfo = z.object({ name: z.string(), active: z.boolean() });

/** The account's server speaks ManageSieve and the login worked. */
export const SieveStatus = z.object({
  supported: z.literal(true),
  implementation: z.string().nullable(),
  /** The server's Sieve extensions, lower-cased. The vacation screen reads `vacation`, `date`, `relational`. */
  extensions: z.array(z.string()),
  scripts: z.array(SieveScriptInfo),
  active: z.string().nullable(),
  /** The active script when it is not Plimail's and does not include it, else null. */
  otherActive: z.string().nullable(),
  /**
   * New backend only (the frontend does not read them). `active`: Plimail's script is the active one;
   * `included`: the active script includes it; `inactive`: it does not run.
   */
  placement: z.enum(['active', 'included', 'inactive']).optional(),
  /** False when the user's script is active and the server cannot `include`: a save then answers `other_active`. */
  canInclude: z.boolean().optional(),
  plimail: z.object({
    exists: z.boolean(),
    /** Plimail's script is as Plimail wrote it (or in the old backend's format) and its rules fit the screen. */
    managed: z.boolean(),
    rules: z.array(SieveRule),
    vacation: SieveVacation.nullable(),
    /** The text of the `plimail` script, null when there is none. */
    content: z.string().nullable(),
  }),
});

/** The account cannot use server filters. `reason` is a SieveError code, or `oauth`. */
export const SieveUnsupported = z.object({
  supported: z.literal(false),
  reason: z.string(),
});

export const SieveStatusResponse = z.union([SieveStatus, SieveUnsupported]);

export const SieveAccountParams = z.object({ accountId: z.string() });
export const SieveScriptParams = z.object({ accountId: z.string(), name: z.string() });

const flag = z.boolean().optional();

export const SieveCheckBody = z.object({ content: z.string() });
export const SieveRulesBody = z.object({
  rules: z.array(z.unknown()),
  activate: flag,
  replaceActive: flag,
  overwrite: flag,
});
export const SieveVacationBody = z.object({
  vacation: z.record(z.string(), z.unknown()),
  activate: flag,
  replaceActive: flag,
  overwrite: flag,
});
export const SieveSaveScriptBody = z.object({
  content: z.string(),
  activate: flag,
  replaceActive: flag,
  overwrite: flag,
});
export const SieveSetActiveBody = z.object({
  name: z.string().nullable().optional(),
  replaceActive: flag,
});

export const SieveScriptBody = z.object({ name: z.string(), content: z.string() });
export const SieveCheckResult = z.object({ warnings: z.string().nullable() });
export const SieveSaved = z.object({
  ok: z.literal(true),
  warnings: z.string().nullable(),
  active: z.string().nullable(),
  /** Rules and reply saves only: where Plimail's script now runs from. */
  placement: z.enum(['active', 'included']).optional(),
});
export const SieveActiveSet = z.object({ ok: z.literal(true), active: z.string().nullable() });

/** A 400: a plain message, or one with a code (`invalid_rule` also carries the rule's `index`). */
export const SieveBadRequest = ErrorBody.extend({
  code: z.string().optional(),
  index: z.number().int().optional(),
});

/** Nothing was written; `active` names the active script, `name` the script Plimail did not write. */
export const SieveConflict = ErrorBody.extend({
  code: z.enum(['other_active', 'not_plimail', 'plimail_edited']),
  active: z.string().optional(),
  name: z.string().optional(),
});

/** The server refused the script or command; `error` is its text. */
export const SieveRejected = ErrorBody.extend({
  code: z.literal('sieve_rejected'),
  serverCode: z.string().nullable(),
});

export const SieveRateLimited = ErrorBody.extend({ code: z.literal('rate_limited') });

export const SieveUpstreamFailure = ErrorBody.extend({
  code: z.enum(['sieve_auth_failed', 'sieve_unavailable', 'sieve_failed']),
});

/** Script writes are switched off (`SIEVE_READ_ONLY` or `IMAP_READ_ONLY`): nothing was sent. */
export const SieveReadOnly = ErrorBody.extend({ code: z.literal('sieve_read_only') });

const failures = {
  400: SieveBadRequest,
  401: ErrorBody,
  404: ErrorBody,
  429: SieveRateLimited,
  502: SieveUpstreamFailure,
} as const;

export const sieveRoutes = defineRoutes([
  {
    id: 'sieve.status',
    method: 'GET',
    path: '/api/sieve/:accountId',
    auth: 'session',
    params: SieveAccountParams,
    responses: { 200: SieveStatusResponse, ...failures, 422: SieveRejected },
    spec: `${SPEC}#sievestatus`,
  },
  {
    id: 'sieve.getScript',
    method: 'GET',
    path: '/api/sieve/:accountId/scripts/:name',
    auth: 'session',
    params: SieveScriptParams,
    responses: { 200: SieveScriptBody, ...failures, 422: SieveRejected },
    spec: `${SPEC}#sievegetscript`,
  },
  {
    id: 'sieve.check',
    method: 'POST',
    path: '/api/sieve/:accountId/check',
    auth: 'session',
    params: SieveAccountParams,
    body: SieveCheckBody,
    responses: { 200: SieveCheckResult, ...failures, 422: SieveRejected },
    spec: `${SPEC}#sievecheck`,
  },
  {
    id: 'sieve.saveRules',
    method: 'PUT',
    path: '/api/sieve/:accountId/rules',
    auth: 'session',
    params: SieveAccountParams,
    body: SieveRulesBody,
    responses: { 200: SieveSaved, ...failures, 409: SieveConflict, 422: SieveRejected, 503: SieveReadOnly },
    spec: `${SPEC}#sievesaverules`,
  },
  {
    id: 'sieve.saveVacation',
    method: 'PUT',
    path: '/api/sieve/:accountId/vacation',
    auth: 'session',
    params: SieveAccountParams,
    body: SieveVacationBody,
    responses: { 200: SieveSaved, ...failures, 409: SieveConflict, 422: SieveRejected, 503: SieveReadOnly },
    spec: `${SPEC}#sievesavevacation`,
  },
  {
    id: 'sieve.saveScript',
    method: 'PUT',
    path: '/api/sieve/:accountId/scripts/:name',
    auth: 'session',
    params: SieveScriptParams,
    body: SieveSaveScriptBody,
    responses: { 200: SieveSaved, ...failures, 409: SieveConflict, 422: SieveRejected, 503: SieveReadOnly },
    spec: `${SPEC}#sievesavescript`,
  },
  {
    id: 'sieve.setActive',
    method: 'POST',
    path: '/api/sieve/:accountId/active',
    auth: 'session',
    params: SieveAccountParams,
    body: SieveSetActiveBody,
    responses: {
      200: SieveActiveSet,
      ...failures,
      409: SieveConflict,
      422: SieveRejected,
      503: SieveReadOnly,
    },
    spec: `${SPEC}#sievesetactive`,
  },
]);

type Id = (typeof sieveRoutes)[number]['id'];

export function sieveRoute<I extends Id>(id: I): Extract<(typeof sieveRoutes)[number], { id: I }> {
  const r = sieveRoutes.find((x) => x.id === id);
  if (!r) throw new Error(`unknown route id: ${id}`);
  return r as Extract<(typeof sieveRoutes)[number], { id: I }>;
}

export type SieveRuleT = z.infer<typeof SieveRule>;
export type SieveVacationT = z.infer<typeof SieveVacation>;
export type SieveSupported = z.infer<typeof SieveStatus>;
