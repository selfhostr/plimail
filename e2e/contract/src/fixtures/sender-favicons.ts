import { defineFixtures } from './types.ts';

/**
 * Fixtures of the sender-favicons routes. A real icon would be fetched from the internet (the old backend
 * asks a third-party service, the new one the domain itself), so only the answers that need no network run:
 * a refused domain (empty 400 on both backends) and no session.
 */
export default defineFixtures({
  'senderFavicons.get': [
    { name: 'bad domain', params: { domain: 'localhost' }, expectStatus: 400 },
    { name: 'no session', params: { domain: 'example.com' }, anonymous: true, expectStatus: 401 },
  ],
});
