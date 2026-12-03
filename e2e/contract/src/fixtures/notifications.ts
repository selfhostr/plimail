import { NO_ID } from './helpers.ts';
import { defineFixtures } from './types.ts';

/** Fixtures of the notifications routes (specs/api/notifications.md): new routes, the old backend has none. */
const NEW = 'new route (#49): the old backend has none';

export default defineFixtures({
  'notifications.list': [
    { name: 'ok', legacySkip: NEW },
    { name: 'limit over the cap', query: { limit: '500' }, legacySkip: NEW },
    { name: 'invalid limit', query: { limit: 'abc' }, expectStatus: 400, legacySkip: NEW },
  ],
  'notifications.markRead': [
    { name: 'all', body: { all: true }, legacySkip: NEW },
    { name: "ids that are not the user's", body: { ids: [NO_ID] }, legacySkip: NEW },
    { name: 'invalid ids', body: { ids: ['not-an-id'] }, expectStatus: 400, legacySkip: NEW },
  ],
  'notifications.clear': { name: 'ok', legacySkip: NEW },
});
