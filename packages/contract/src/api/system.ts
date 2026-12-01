// Liveness, version and update check: three session-free reads defined in the old `index.js`.
// Behaviour: specs/api/system.md.
import { z } from 'zod';
import { ErrorBody } from '../common.ts';
import { defineRoutes } from '../route.ts';

const SPEC = 'specs/api/system.md';

export const HealthBody = z.object({ status: z.string() });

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
