import { defineFixtures, type FixtureCase } from './types.ts';

/**
 * Fixtures of the chat decorations (specs/api/chat-decorations.md): new routes, the old backend has none. The reads
 * find the admin in no org (404); in the write phase the chat fixtures (chatAdmin.*, run first) have put the admin in
 * the run's org. Nothing to destroy: the row goes with the user.
 */
const NEW = 'new route (team chat decorations): the old backend has none';

const w = <T extends FixtureCase>(c: T): T => ({ phase: 'write', legacySkip: NEW, ...c });

// The images are files of the server (PLIMAIL_DECORATIONS_DIR): the lab has none, so every write-phase call finds the
// feature off (404 decorations_unavailable); the rules are in apps/api/src/routes/chatDecorations.test.ts.
const OFF = { expectStatus: 404 } as const;

export default defineFixtures({
  'chat.decorationImage': [
    { name: 'in no org', params: { file: 'or.webp' }, expectStatus: 404, legacySkip: NEW },
    w({ name: 'no images on the server', params: { file: 'or.webp' }, ...OFF }),
    w({ name: 'not a decoration', params: { file: 'x.png' }, invalidInput: true, expectStatus: 400 }),
  ],
  'chat.decorationDirectory': [
    { name: 'in no org', expectStatus: 404, legacySkip: NEW },
    w({ name: 'no images on the server', ...OFF }),
  ],
  'chat.wearDecoration': [
    { name: 'in no org', phase: 'read', body: { decoration: 'or' }, expectStatus: 404, legacySkip: NEW },
    w({ name: 'no images on the server', body: { decoration: 'or' }, ...OFF }),
    w({ name: 'unknown', body: { decoration: 'nope' }, invalidInput: true, expectStatus: 400 }),
  ],
});
