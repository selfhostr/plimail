import { v11EmptyRoutes } from '@plimail/contract';
import { type DomainFixtures, defineFixtures } from './types.ts';

// The contract describes these routes as the new backend answers them in V1 (empty, or 404
// `not_available`): the old backend implements them, so they only run against the new one.
const reason = 'V1.1-empty: the contract has the new answer, the old backend implements the route';

/** Fixtures of the v1-1-empty routes, by route id. See e2e/README.md. */
export default defineFixtures(
  Object.fromEntries(v11EmptyRoutes.map((route) => [route.id, { legacySkip: reason }])) as DomainFixtures,
);
