import { defineFixtures, type FixtureCase } from './types.ts';

/**
 * Fixtures of the chat decorations (specs/api/chat-decorations.md): the two routes kept for the installed apps. The
 * reads find the admin in no org (404); in the write phase the chat fixtures (chatAdmin.*, run first) have put the
 * admin in the run's org.
 */
const NEW = 'new route (team chat decorations): the old backend has none';

const w = <T extends FixtureCase>(c: T): T => ({ phase: 'write', legacySkip: NEW, ...c });

export default defineFixtures({
  'chat.decorationDirectory': [
    { name: 'in no org', expectStatus: 404, legacySkip: NEW },
    w({ name: 'empty', expectStatus: 200 }),
  ],
  'chat.wearDecoration': [
    { name: 'in no org', phase: 'read', body: { decoration: 'or' }, expectStatus: 404, legacySkip: NEW },
    w({ name: 'nothing can be worn', body: { decoration: 'or' }, expectStatus: 404 }),
  ],
});
