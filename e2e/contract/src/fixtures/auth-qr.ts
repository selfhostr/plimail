import { authQrRoutes } from '@plimail/contract';
import { defineFixtures } from './types.ts';

// QR sign-in (specs/api/auth.md#qr-sign-in): every flow needs two clients (the one that shows the QR and the
// one that scans it) within 60 to 120 s; the unit tests of apps/api (routes/authQr.test.ts) cover them.
const SKIP =
  'needs a second client to claim or scan the QR within its lifetime; routes/authQr.test.ts covers it';

export default defineFixtures(Object.fromEntries(authQrRoutes.map((r) => [r.id, { skip: SKIP }])));
