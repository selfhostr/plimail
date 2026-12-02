import { defineFixtures } from './types.ts';

/** Fixtures of the notifications routes (specs/api/notifications.md): new routes, the old backend has none. */
const NEW = 'new route (#49): the old backend has none';

export default defineFixtures({
  'notifications.list': { name: 'ok', legacySkip: NEW },
  'notifications.markRead': { name: 'all', body: { all: true }, legacySkip: NEW },
  'notifications.clear': { name: 'ok', legacySkip: NEW },
});
