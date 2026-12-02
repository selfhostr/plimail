// `accounts.setSyncedFolders` is NOT in the contract yet: the folder choice of the first-run flow needs it
// and it is requested from Theroxat on issue #49 (see the PR). Until it lands the flow treats a 404 as "the
// server syncs every folder" and says so. When it is in `@plimail/contract`, delete this file and take the
// route from `route()`: only `api.call` in `AddAccountFlow.tsx` and the mock change.
import { defineRoutes, ErrorBody, OkBody } from '@plimail/contract';
import { z } from 'zod';

const onboardingRoutes = defineRoutes([
  {
    id: 'accounts.setSyncedFolders',
    method: 'PUT',
    path: '/api/accounts/:id/synced-folders',
    auth: 'session',
    params: z.object({ id: z.uuid() }),
    body: z.object({ paths: z.array(z.string().min(1)).max(2000) }),
    responses: { 200: OkBody, 400: ErrorBody, 401: ErrorBody, 404: ErrorBody },
    spec: 'specs/api/accounts.md#accountssetsyncedfolders',
  },
]);

export const [setSyncedFolders] = onboardingRoutes;

/** The path alone, for the mock server. */
export const onboardingPaths = { setSyncedFolders: setSyncedFolders.path } as const;
