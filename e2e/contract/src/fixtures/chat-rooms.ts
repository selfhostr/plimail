import { NO_ID } from './helpers.ts';
import { defineFixtures, type FixtureCase } from './types.ts';

/**
 * Fixtures of the chat voice rooms (specs/api/chat-rooms.md): new routes, the old backend has none. The lab has no
 * LiveKit server, so every route answers `404 chat_rooms_unavailable` once its input is valid (a bad input is still a
 * 400, checked first). What a LiveKit server makes possible is covered by apps/api routes/chatRooms.test.ts on a
 * fake one; coverage-allowlist.ts says so for each pair left out here.
 */
const NEW = 'new route (team chat voice rooms): the old backend has none';
const off = (c: FixtureCase = {}): FixtureCase => ({
  name: 'voice rooms not set up',
  expectStatus: 404,
  legacySkip: NEW,
  ...c,
});
const bad = (c: FixtureCase): FixtureCase => ({
  name: 'malformed id',
  invalidInput: true,
  expectStatus: 400,
  legacySkip: NEW,
  ...c,
});

export default defineFixtures({
  'chat.rooms': [off()],
  'chat.createRoom': [
    off({ body: { name: 'Lobby', access: 'org' } }),
    bad({ name: 'empty name', body: { name: '', access: 'org' } }),
  ],
  'chat.updateRoom': [
    off({ params: { id: NO_ID }, body: { name: 'New' } }),
    bad({ params: { id: 'not-an-id' }, body: {} }),
  ],
  'chat.setRoomSettings': [
    off({ params: { id: NO_ID }, body: { hidden: true } }),
    bad({ params: { id: 'not-an-id' }, body: { hidden: true } }),
  ],
  'chat.deleteRoom': [off({ params: { id: NO_ID } }), bad({ params: { id: 'not-an-id' } })],
  'chat.joinRoom': [off({ params: { id: NO_ID } }), bad({ params: { id: 'not-an-id' } })],
  'chat.muteRoomParticipant': [
    off({ params: { id: NO_ID, identity: 'someone' } }),
    bad({ params: { id: 'not-an-id', identity: 'someone' } }),
  ],
  'chat.roomPresence': [
    off({ params: { id: NO_ID }, body: { deafened: true } }),
    bad({ params: { id: 'not-an-id' }, body: { deafened: true } }),
    bad({ name: 'no state', params: { id: NO_ID }, body: {} }),
  ],
  'chat.removeRoomParticipant': [
    off({ params: { id: NO_ID, identity: 'someone' } }),
    bad({ params: { id: 'not-an-id', identity: 'someone' } }),
  ],
});
