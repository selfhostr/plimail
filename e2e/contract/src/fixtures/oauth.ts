import { asInvited } from './helpers.ts';
import { defineFixtures } from './types.ts';

const NEW =
  'new answer (specs/api/oauth.md#integrationslist): the old backend masked the secret and had a redirect URI field';

const NEW_ROUTE = 'a route of this backend (specs/api/oauth.md)';

/**
 * Fixtures of the OAuth routes the run can call: the admin's read of the clients in use. The sign-in routes (start,
 * callback) reach the providers and keep their automatic cases. See e2e/README.md.
 */
export default defineFixtures({
  'integrations.list': [
    { name: 'admin', legacySkip: NEW },
    { name: 'not an admin', client: asInvited('oauth'), expectStatus: 403, legacySkip: NEW },
  ],
  // Saved then removed: the lab has no Microsoft app, and nothing in the run signs in with one.
  'integrations.saveMicrosoft': [
    { name: 'ok', body: { clientId: 'contract-run-app' }, legacySkip: NEW_ROUTE },
    {
      name: 'not an admin',
      client: asInvited('oauth'),
      body: { clientId: 'x' },
      expectStatus: 403,
      legacySkip: NEW_ROUTE,
    },
    { name: 'no application ID', body: { clientId: ' ' }, expectStatus: 400, legacySkip: NEW_ROUTE },
  ],
  'integrations.deleteMicrosoft': [
    { name: 'ok', legacySkip: NEW_ROUTE },
    { name: 'not an admin', client: asInvited('oauth'), expectStatus: 403, legacySkip: NEW_ROUTE },
  ],
  // Never a valid start: it would ask Microsoft for a code.
  'oauth.deviceStart': [
    {
      name: 'an account that is not a string',
      body: { accountId: 5 },
      invalidInput: true,
      expectStatus: 400,
      legacySkip: NEW_ROUTE,
    },
  ],
  'oauth.deviceCheck': [
    { name: 'no sign-in under this id', params: { id: 'none' }, expectStatus: 404, legacySkip: NEW_ROUTE },
  ],
  'oauth.deviceCancel': [
    { name: 'no sign-in under this id', params: { id: 'none' }, expectStatus: 404, legacySkip: NEW_ROUTE },
  ],
});
