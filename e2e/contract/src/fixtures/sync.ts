import { defineFixtures } from './types.ts';

/** Fixtures of the sync routes (specs/api/sync.md). */
export default defineFixtures({
  'sync.status': { name: 'ok', legacySkip: 'new route (#49): the old backend has none' },
  'sync.changes': [
    { name: 'first call is a reset', legacySkip: 'new route (#49, mobile): the old backend has none' },
    {
      name: 'bad cursor',
      query: { cursor: 'not-a-cursor' },
      expectStatus: 400,
      legacySkip: 'new route (#49, mobile): the old backend has none',
    },
  ],
});
