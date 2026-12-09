import { NO_ID, seeded } from './helpers.ts';
import { defineFixtures } from './types.ts';

const NEW = 'new route: the old backend dropped its junk filter';

// The filter stays off: turned on, it could move the lab account's new mail to Junk during the run. Learning
// from the folders only adds examples, and forget drops them again.
/** Fixtures of Settings > Junk filter, by route id. See e2e/README.md. */
export default defineFixtures({
  'junkFilter.updateSettings': [
    { body: { enabled: false, threshold: 0.95 }, legacySkip: NEW },
    {
      name: 'threshold out of range',
      body: { threshold: 0.5 },
      invalidInput: true,
      expectStatus: 400,
      legacySkip: NEW,
    },
  ],
  'junkFilter.learnFromFolders': { legacySkip: NEW },
  'junkFilter.forget': { legacySkip: NEW },
  'junkFilter.log': [
    { query: { limit: '5' }, legacySkip: NEW },
    { name: 'limit 0', query: { limit: '0' }, invalidInput: true, expectStatus: 400, legacySkip: NEW },
  ],
  'junkFilter.messageVerdict': [
    { params: async (ctx) => ({ id: (await seeded(ctx, 'plain')).id }), legacySkip: NEW },
    {
      name: 'malformed id',
      params: { id: 'not-an-id' },
      invalidInput: true,
      expectStatus: 400,
      legacySkip: NEW,
    },
    { name: 'unknown message', params: { id: NO_ID }, expectStatus: 404, legacySkip: NEW },
  ],
});
