import { NO_ID } from './helpers.ts';
import { defineFixtures } from './types.ts';

const NEW = 'new route (#49): the old backend has none';

/** Fixtures of the sync routes (specs/api/sync.md). */
export default defineFixtures({
  'sync.status': { name: 'ok', legacySkip: NEW },
  'sync.now': [
    // Wakes the account's sync cycle; a second call inside the cooldown does nothing and still answers 202.
    { name: 'mail, every account', body: { kind: 'mail' }, legacySkip: NEW },
    { name: 'one account', body: (ctx) => ({ kind: 'mail', accountId: ctx.account.id }), legacySkip: NEW },
    { name: 'unknown kind', body: { kind: 'tasks' }, invalidInput: true, expectStatus: 400, legacySkip: NEW },
    {
      name: 'unknown account',
      body: { kind: 'calendar', accountId: NO_ID },
      expectStatus: 404,
      legacySkip: NEW,
    },
  ],
});
