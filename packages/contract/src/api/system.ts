// Liveness, version and update check: three session-free reads defined in the old `index.js`.
// Behaviour: specs/api/system.md.
import { z } from 'zod';
import { ErrorBody } from '../common.ts';
import { defineRoutes } from '../route.ts';
import { AccountErrorCode } from '../ws.ts';

const SPEC = 'specs/api/system.md';

/**
 * The background body indexer of one account (specs/api/system.md#systemhealth): `filled` of `total`
 * messages have a stored body; `skipped` were left out (too big, gone, empty, failing). `state`: `running`,
 * `paused` (the user or a sync is active), `backoff` (the engine backs the account's connections off),
 * `done` (nothing left), `off` (the indexer is not running for this account).
 */
export const BodyIndexProgress = z.object({
  state: z.enum(['running', 'paused', 'backoff', 'done', 'off']),
  filled: z.number().int().nonnegative(),
  total: z.number().int().nonnegative(),
  skipped: z.number().int().nonnegative(),
});

/**
 * The semantic indexer of one account (specs/search-semantic.md): `filled` of `total` messages have a vector.
 * `state`: `running`, `paused` (a search or the body indexer is ahead), `done`, `off` (`PLIMAIL_SEMANTIC=0`),
 * `unavailable` (no model files or the runtime failed to load: search is full-text only).
 */
export const SemanticIndexProgress = z.object({
  state: z.enum(['running', 'paused', 'done', 'off', 'unavailable']),
  filled: z.number().int().nonnegative(),
  total: z.number().int().nonnegative(),
});

/**
 * How fresh the folder counts of one account are (specs/api/system.md#systemhealth): of its `folders`
 * selectable folders, `stale` have had no successful STATUS within the bound the account's STATUS cadence
 * allows (`boundMs` for the rotating folders; INBOX, asked every cycle, has a shorter one), `neverObserved`
 * have had none at all, and `oldestAgeMs` is the age of the oldest last successful STATUS (null when no
 * folder has one). A healthy account always has `stale` 0.
 */
export const StatusFreshness = z.object({
  folders: z.number().int().nonnegative(),
  stale: z.number().int().nonnegative(),
  neverObserved: z.number().int().nonnegative(),
  oldestAgeMs: z.number().int().nonnegative().nullable(),
  boundMs: z.number().int().positive(),
});

/** One enabled account as the health check sees it (INV-12). `problem` is absent when it is fine. */
export const AccountHealthReport = z.object({
  accountId: z.string(),
  connected: z.boolean(),
  idling: z.boolean(),
  mode: z.enum(['idle', 'poll']).nullable(),
  lastSyncAt: z.string().nullable(),
  lastError: z.string().nullable(),
  problem: z.string().optional(),
  /** Absent when the engine has no body indexer. Never makes the account degraded. */
  bodyIndex: BodyIndexProgress.optional(),
  /** Absent when the instance has no semantic indexer. Never makes the account degraded. */
  semantic: SemanticIndexProgress.optional(),
  /** Absent when the engine does not check it, or has not yet for this account. Never makes it degraded. */
  statusFreshness: StatusFreshness.optional(),
});

/**
 * One remote CardDAV or CalDAV account (address books, calendars) as the health check sees it. Same rule as
 * the mail accounts: `problem` is absent when it is fine.
 */
export const DavAccountHealthReport = z.object({
  accountId: z.string(),
  kind: z.enum(['carddav', 'caldav']),
  lastSyncAt: z.string().nullable(),
  lastError: z.string().nullable(),
  problem: z.string().optional(),
});

/**
 * What the requests of signed-in people showed in the last 24 hours, on a server whose APP_URL is https.
 * `proxySilent`: their browser is on HTTPS and the reverse proxy does not say so (`X-Forwarded-Proto`).
 * `plainHttp`: someone uses it over plain HTTP. Neither makes the server degraded.
 */
export const HttpsReport = z.object({ proxySilent: z.boolean(), plainHttp: z.boolean() });

/**
 * `status` is `ok` or `degraded`; the front reads only the HTTP status, monitors read `status`. `accounts`
 * is present only for an unlocked admin session or a request carrying the `HEALTH_TOKEN` bearer token.
 */
export const HealthBody = z.object({
  status: z.string(),
  accounts: z.array(AccountHealthReport).optional(),
  /** With `accounts`, and under the same rule: the remote CardDAV and CalDAV accounts. */
  davAccounts: z.array(DavAccountHealthReport).optional(),
  /** With `accounts`, and under the same rule; absent before this was reported. */
  https: HttpsReport.optional(),
});

/** `sha` is empty for a request without a session or the `HEALTH_TOKEN`. */
export const VersionBody = z.object({ version: z.string(), sha: z.string() });

export const UpdateStatusBody = z.object({
  current: z.string(),
  latest: z.string().nullable(),
  /** Absent when the update check is disabled. */
  url: z.string().optional(),
  updateAvailable: z.boolean(),
  disabled: z.boolean(),
});

/**
 * `salt` keys the pseudonyms of the report. The web sends its own (hex, 16-64 characters) and computes the
 * same pseudonyms for the accounts of its half of the report; absent, the server draws one and returns it.
 */
export const DiagnosticsReportInput = z.object({
  salt: z
    .string()
    .regex(/^[0-9a-f]{16,64}$/i)
    .optional(),
});

/** A coarse service label; the host itself never leaves (a custom domain would identify its owner). */
export const DiagnosticsProvider = z.enum([
  'gmail',
  'outlook',
  'icloud',
  'yahoo',
  'fastmail',
  'purelymail',
  'zoho',
  'proton',
  'imap',
  'unknown',
]);

/**
 * One account of the caller. `ref` is `HMAC-SHA256(key = salt, message = account id)` in hex, first 10
 * characters: stable inside one report, unlinkable between reports. No name, address, host or id.
 */
export const DiagnosticsAccount = z.object({
  ref: z.string(),
  provider: DiagnosticsProvider,
  authType: z.enum(['oauth', 'password']),
  enabled: z.boolean(),
  state: z.enum(['idle', 'syncing', 'polling', 'reconnecting', 'failed', 'stopped']),
  mode: z.enum(['idle', 'poll']).nullable(),
  connected: z.boolean(),
  idling: z.boolean(),
  /** The engine's own verdict (its text is withheld: it may quote a server). */
  problem: z.boolean(),
  /** The account's last stored sync error, by code only. */
  syncErrorCode: z.string().nullable(),
  /** Errors the engine reported since this process started (at most the last 10), counted by code. */
  recentErrors: z.partialRecord(AccountErrorCode, z.number().int()),
  lastSyncAgeSeconds: z.number().int().nullable(),
  folders: z.number().int(),
  messages: z.number().int(),
  pendingFlagPushes: z.number().int(),
});

export const DiagnosticsReportBody = z.object({
  generatedAt: z.string(),
  salt: z.string(),
  server: z.object({
    version: z.string(),
    sha: z.string(),
    node: z.string(),
    uptimeSeconds: z.number().int(),
  }),
  database: z.object({
    ok: z.boolean(),
    latencyMs: z.number().int().nullable(),
    /** The migrations this build applies at start: how many, and the name of the last. */
    migrations: z.object({ count: z.number().int(), latest: z.string() }),
  }),
  totals: z.object({
    accounts: z.number().int(),
    folders: z.number().int(),
    messages: z.number().int(),
    pendingFlagPushes: z.number().int(),
  }),
  accounts: z.array(DiagnosticsAccount),
});
export type DiagnosticsReportBody = z.infer<typeof DiagnosticsReportBody>;

export const systemRoutes = defineRoutes([
  {
    id: 'system.health',
    method: 'GET',
    path: '/api/health',
    auth: 'none',
    responses: { 200: HealthBody, 500: ErrorBody },
    spec: `${SPEC}#systemhealth`,
  },
  {
    id: 'system.version',
    method: 'GET',
    path: '/api/version',
    auth: 'none',
    responses: { 200: VersionBody, 500: ErrorBody },
    spec: `${SPEC}#systemversion`,
  },
  {
    id: 'system.update',
    method: 'GET',
    path: '/api/update',
    auth: 'none',
    responses: { 200: UpdateStatusBody, 500: ErrorBody },
    spec: `${SPEC}#systemupdate`,
  },
  {
    id: 'diagnostics.report',
    method: 'POST',
    path: '/api/diagnostics/report',
    auth: 'session',
    body: DiagnosticsReportInput,
    responses: { 200: DiagnosticsReportBody, 400: ErrorBody, 401: ErrorBody, 429: ErrorBody },
    spec: `${SPEC}#diagnosticsreport`,
  },
]);
