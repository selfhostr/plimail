import { defineFixtures } from './types.ts';

/** Fixtures of the sync routes (specs/api/sync.md). */
export default defineFixtures({
  'sync.status': { name: 'ok', legacySkip: 'new route (#49): the old backend has none' },
});
