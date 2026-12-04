import { NO_ID } from './helpers.ts';
import { defineFixtures } from './types.ts';

const NEW = 'new route: the old backend has no sync now (sync.md#syncnow)';

/** Fixtures of the sync routes (specs/api/sync.md). */
export default defineFixtures({
  'sync.status': { name: 'ok', legacySkip: 'new route (#49): the old backend has none' },
  'sync.now': [
    { name: 'ok', body: (ctx) => ({ kind: 'mail', accountId: ctx.account.id }), legacySkip: NEW },
    {
      name: 'unknown kind',
      body: { kind: 'tasks' },
      invalidInput: true,
      expectStatus: 400,
      legacySkip: NEW,
    },
    {
      name: 'unknown account',
      body: { kind: 'mail', accountId: NO_ID },
      expectStatus: 404,
      legacySkip: NEW,
    },
  ],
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
