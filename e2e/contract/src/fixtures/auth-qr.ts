import { authQrRoutes } from '@plimail/contract';
import { defineFixtures } from './types.ts';

// QR sign-in (specs/api/auth.md#qr-sign-in): the contract is on main before the routes, so web and iOS can
// mock it. Every route is skipped until the routes land; the fixtures come with them.
const SKIP = 'QR sign-in routes not implemented yet (contract first)';

export default defineFixtures(Object.fromEntries(authQrRoutes.map((r) => [r.id, { skip: SKIP }])));
