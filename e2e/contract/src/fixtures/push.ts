import { NO_ID } from './helpers.ts';
import { defineFixtures } from './types.ts';

/** Fixtures of the native app push routes (specs/api/push.md): new routes, the old backend has none. */
const NEW = 'new route (native app push): the old backend has none';

const P256DH = `B${'A'.repeat(86)}`;
const AUTH = 'A'.repeat(22);
const registration = {
  platform: 'android',
  endpoint: 'https://push.example.org/push/contract-run-endpoint-token',
  keys: { p256dh: P256DH, auth: AUTH },
  appVersion: '0.1.0',
  locale: 'en',
};

export default defineFixtures({
  'push.config': { name: 'ok', legacySkip: NEW },
  'push.listDevices': { name: 'ok', legacySkip: NEW },
  'push.registerDevice': [
    // The run has no VAPID key and no relay: native push is off.
    { name: 'not configured', body: registration, expectStatus: 503, legacySkip: NEW },
    {
      name: 'invalid platform',
      body: { ...registration, platform: 'web' },
      invalidInput: true,
      expectStatus: 400,
      legacySkip: NEW,
    },
  ],
  'push.unregisterDevice': [
    { name: 'malformed id', params: { id: 'not-an-id' }, expectStatus: 400, legacySkip: NEW },
    { name: 'unknown id', params: { id: NO_ID }, expectStatus: 404, legacySkip: NEW },
  ],
});
