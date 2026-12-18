import { asInvited } from './helpers.ts';
import { defineFixtures } from './types.ts';

const NEW =
  'new answer (specs/api/oauth.md#integrationslist): the old backend masked the secret and had a redirect URI field';

/**
 * Fixtures of the OAuth routes the run can call: the admin's read of the clients in use. The sign-in routes (start,
 * callback) reach the providers and keep their automatic cases. See e2e/README.md.
 */
export default defineFixtures({
  'integrations.list': [
    { name: 'admin', legacySkip: NEW },
    { name: 'not an admin', client: asInvited('oauth'), expectStatus: 403, legacySkip: NEW },
  ],
});
