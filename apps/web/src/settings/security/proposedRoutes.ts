// The one route Réglages > Sécurité needs and the contract does not have yet (TOTP recovery codes, asked on
// #49, specs/api/auth.md section 7). The UI shows « Pas encore disponible » when the server answers 404.
import { defineRoutes, ErrorBody } from '@plimail/contract';
import { z } from 'zod';

export const proposedRoutes = defineRoutes([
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
]);

export const [recoveryCodesRoute] = proposedRoutes;
