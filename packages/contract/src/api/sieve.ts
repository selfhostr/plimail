import { z } from 'zod';
import { ErrorBody } from '../common.ts';
import { defineRoutes } from '../route.ts';

// Server filters and the out-of-office reply over ManageSieve (RFC 5804): specs/api/sieve.md.
// Settings > Server filters (`ServerFiltersSection.jsx`) and Settings > Out of office
// (`VacationSection.jsx`) are the only callers.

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

/**
 * One condition of a server filter. `from`, `to`, `recipient` (To or Cc), `subject` and `header` (named by
 * `headerName`) take `contains`, `not_contains`, `equals`, `starts_with`, `ends_with`; `size` takes `over` or
 * `under` and a value such as `500K` or `10M`.
 */
export const SieveFilterCondition = z.object({
  field: z.enum(['from', 'to', 'recipient', 'subject', 'header', 'size']),
  operator: z.enum(['contains', 'not_contains', 'equals', 'starts_with', 'ends_with', 'over', 'under']),
  value: z.string(),
  headerName: z.string().optional(),
});

/** One action: file into a folder, add a flag (`\Seen` marks read, `\Flagged` flags), discard, or redirect. */
export const SieveFilterAction = z.discriminatedUnion('type', [
  z.object({ type: z.literal('fileinto'), folder: z.string() }),
  z.object({ type: z.literal('addflag'), flag: z.string() }),
  z.object({ type: z.literal('discard') }),
  /** `copy`: the message is also kept in the mailbox (a forward), not only sent on (a redirect). */
  z.object({ type: z.literal('redirect'), address: z.string(), copy: z.boolean() }),
]);

/** A server filter as Plimail writes it into its script, in the order the server runs them. */
export const SieveFilter = z.object({
  name: z.string(),
  logic: z.enum(['all', 'any']),
  conditions: z.array(SieveFilterCondition),
  actions: z.array(SieveFilterAction),
  /** No later filter runs on a message this one matched. */
  stop: z.boolean(),
  /** `false`: kept in the script but never matches. Absent means on. */
  enabled: z.literal(false).optional(),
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
  /** False while script writes are switched off (`SIEVE_READ_ONLY`, `IMAP_READ_ONLY`): every save answers 503. */
  writable: z.boolean().optional(),
  plimail: z.object({
    exists: z.boolean(),
    /** Plimail's script is as Plimail wrote it (or in the old backend's format) and its rules fit the screen. */
    managed: z.boolean(),
    rules: z.array(SieveRule),
    vacation: SieveVacation.nullable(),
    /** The text of the `plimail` script, null when there is none. */
    content: z.string().nullable(),
    /**
     * Every filter of Plimail's script, in order, for `sieve.saveFilters`; `[]` when there is no script, null when
     * it was edited by hand (the screen shows it read only and never rewrites it).
     */
    filters: z.array(SieveFilter).nullable().optional(),
    /** Names the filters as read; `sieve.saveFilters` takes it back to refuse a save over newer filters. */
    revision: z.string().optional(),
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

/**
 * `activate`, `replaceActive`, `overwrite`: the front sends booleans. Any other value reads as the old router read
 * it (`!!value`, the default only when absent), so `null` is false and `"yes"` true, never a 400 that would name
 * another field (specs/api/sieve.md, Body flags).
 */
const flag = z
  .unknown()
  .optional()
  .transform((v) => (v === undefined ? undefined : Boolean(v)));

export const SieveCheckBody = z.object({ content: z.string() });
export const SieveRulesBody = z.object({
  rules: z.array(z.unknown()),
  /** The account password, when the save adds a new external forward target and no sign-in is recent. */
  currentPassword: z.unknown().optional(),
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
  /** The account password, when the save adds a new external forward target and no sign-in is recent. */
  currentPassword: z.unknown().optional(),
  activate: flag,
  replaceActive: flag,
  overwrite: flag,
});
export const SieveFiltersBody = z.object({
  filters: z.array(z.unknown()),
  /** `plimail.revision` of the status the screen edited; another one answers `409 stale`. */
  revision: z.string().optional(),
  /** The account password, when the save adds a new external forward target and no sign-in is recent. */
  currentPassword: z.unknown().optional(),
  activate: flag,
  replaceActive: flag,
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
  code: z.enum(['other_active', 'not_plimail', 'plimail_edited', 'stale']),
  active: z.string().optional(),
  name: z.string().optional(),
});

/** The server refused the script or command; `error` is its text. */
export const SieveRejected = ErrorBody.extend({
  code: z.literal('sieve_rejected'),
  serverCode: z.string().nullable(),
});

export const SieveRateLimited = ErrorBody.extend({ code: z.literal('rate_limited') });

/**
 * A save that adds a new external forward target needs a fresh re-authentication: `reauth_required` (send
 * `currentPassword`) or `wrong_password`.
 */
export const SieveReauth = ErrorBody.extend({ code: z.enum(['reauth_required', 'wrong_password']) });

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
    responses: {
      200: SieveSaved,
      ...failures,
      409: SieveConflict,
      422: SieveRejected,
      403: SieveReauth,
      503: SieveReadOnly,
    },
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
    responses: {
      200: SieveSaved,
      ...failures,
      409: SieveConflict,
      422: SieveRejected,
      403: SieveReauth,
      503: SieveReadOnly,
    },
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
  {
    id: 'sieve.saveFilters',
    method: 'PUT',
    path: '/api/sieve/:accountId/filters',
    auth: 'session',
    params: SieveAccountParams,
    body: SieveFiltersBody,
    responses: {
      200: SieveSaved,
      ...failures,
      409: SieveConflict,
      422: SieveRejected,
      403: SieveReauth,
      503: SieveReadOnly,
    },
    spec: `${SPEC}#sievesavefilters`,
  },
]);
