import { defineFixtures, type FixtureCase } from './types.ts';

/**
 * Fixtures of the chat presence (specs/api/chat-presence.md): new routes, the old backend has none. The reads find
 * the admin in no org (404); in the write phase the chat fixtures (chatAdmin.*, run first) have put the admin in
 * the run's org. Nothing to destroy: the settings go with the org membership's user.
 */
const NEW = 'new route (team chat presence): the old backend has none';

const w = <T extends FixtureCase>(c: T): T => ({ phase: 'write', legacySkip: NEW, ...c });

export default defineFixtures({
  'chat.presence': [{ name: 'in no org', expectStatus: 404, legacySkip: NEW }, w({ name: 'ok' })],
  'chat.presenceSettings': [{ name: 'in no org', expectStatus: 404, legacySkip: NEW }, w({ name: 'ok' })],
  'chat.updatePresenceSettings': [
    {
      name: 'in no org',
      phase: 'read',
      body: { status: 'away' },
      expectStatus: 404,
      legacySkip: NEW,
    },
    w({ name: 'ok', body: { status: 'away', calendarDnd: true } }),
    w({ name: 'back to automatic', body: { status: null } }),
    w({ name: 'nothing to update', body: {}, invalidInput: true, expectStatus: 400 }),
    w({ name: 'unknown status', body: { status: 'busy' }, invalidInput: true, expectStatus: 400 }),
  ],
});
