// Liveness, version and update check: three session-free reads defined in the old `index.js`.
// Behaviour: specs/api/system.md.
import { z } from 'zod';
import { ErrorBody } from '../common.ts';
import { defineRoutes } from '../route.ts';

const SPEC = 'specs/api/system.md';

/** One enabled account as the health check sees it (INV-12). `problem` is absent when it is fine. */
export const AccountHealthReport = z.object({
  accountId: z.string(),
  connected: z.boolean(),
  idling: z.boolean(),
  mode: z.enum(['idle', 'poll']).nullable(),
  lastSyncAt: z.string().nullable(),
  lastError: z.string().nullable(),
  problem: z.string().optional(),
});

/**
 * `status` is `ok` or `degraded`; the front reads only the HTTP status, monitors read `status`. `accounts`
 * is present only for an unlocked admin session or a request carrying the `HEALTH_TOKEN` bearer token.
 */
export const HealthBody = z.object({
  status: z.string(),
  accounts: z.array(AccountHealthReport).optional(),
});

export const VersionBody = z.object({ version: z.string(), sha: z.string() });

export const UpdateStatusBody = z.object({
  current: z.string(),
  latest: z.string().nullable(),
  /** Absent when the update check is disabled. */
  url: z.string().optional(),
  updateAvailable: z.boolean(),
  disabled: z.boolean(),
});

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
]);
