import { v11EmptyRoutes } from '@plimail/contract';
import { v11EmptyCase } from './helpers.ts';
import { type DomainFixtures, defineFixtures, type FixtureCase } from './types.ts';

// The contract describes these routes as the new backend answers them in V1 (empty, or 404
// `not_available`): the old backend implements them, so they only run against the new one.
const reason = 'V1.1-empty: the contract has the new answer, the old backend implements the route';

/** Bodies the contract requires, as the frontend sends them. */
const BODIES: Record<string, FixtureCase['body']> = {
  'pgp.lookup': { emails: ['someone@example.com'] },
  // Implemented in V1 (the password change needs it).
  'pgp.verifyPassword': (ctx) => ({ password: ctx.admin.password }),
};

/** Fixtures of the v1-1-empty routes, by route id. See e2e/README.md. */
export default defineFixtures(
  Object.fromEntries(
    v11EmptyRoutes.map((route) => {
      const body = BODIES[route.id];
      return [route.id, { ...v11EmptyCase(route, reason), ...(body ? { body } : {}) }];
    }),
  ) as DomainFixtures,
);
