import { asInvited } from './helpers.ts';
import { defineFixtures } from './types.ts';

const NEW =
  'new answer (specs/api/oauth.md#integrationslist): the old backend masked the secret and had a redirect URI field';
/** A client no provider knows: the run never signs in with it, and removes it at the end. */
const CLIENT = {
  clientId: 'contract-tests.apps.googleusercontent.com',
  clientSecret: 'contract-tests-secret',
};

/**
 * Fixtures of the OAuth routes the run can call: the admin's client settings. The sign-in routes (start,
 * callback) reach the providers and keep their automatic cases. See e2e/README.md.
 */
export default defineFixtures({
  'integrations.list': [
    { name: 'admin', legacySkip: NEW },
    { name: 'not an admin', client: asInvited('oauth'), expectStatus: 403, legacySkip: NEW },
  ],
  'integrations.save': [
    { name: 'google', params: { provider: 'google' }, body: CLIENT, legacySkip: NEW },
    {
      name: 'tenant that is not a name',
      params: { provider: 'microsoft' },
      body: { clientId: 'contract-tests', tenantId: 'not a tenant' },
      expectStatus: 400,
      legacySkip: NEW,
    },
    {
      name: 'not an admin',
      params: { provider: 'google' },
      body: CLIENT,
      client: asInvited('oauth'),
      expectStatus: 403,
      legacySkip: NEW,
    },
  ],
  'integrations.delete': [
    {
      name: 'not an admin',
      params: { provider: 'google' },
      client: asInvited('oauth'),
      expectStatus: 403,
      legacySkip: NEW,
    },
    {
      name: 'unknown provider',
      params: { provider: 'yahoo' },
      invalidInput: true,
      expectStatus: 400,
      legacySkip: NEW,
    },
    // Among the deletes, after every write: the backend under test is left without the run's client. Not in
    // the last phase, where auth.logout (an earlier domain) has already ended the session.
    { name: 'google', params: { provider: 'google' }, phase: 'destroy', legacySkip: NEW },
  ],
});
