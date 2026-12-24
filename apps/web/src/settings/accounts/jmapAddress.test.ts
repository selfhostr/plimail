import { expect, it } from 'vitest';
import { jmapAddressNeeded } from './jmapAddress.ts';

it('reads the host and the URL out of the server sentence', () => {
  expect(
    jmapAddressNeeded(
      "JMAP: the mail server found for this address is jmap.hosteur.test, on another domain, and nothing was sent to it. If it is your provider's, enter https://jmap.hosteur.test/.well-known/jmap as the session URL and try again",
    ),
  ).toEqual({ host: 'jmap.hosteur.test', url: 'https://jmap.hosteur.test/.well-known/jmap' });
});

it('knows no other sentence', () => {
  expect(jmapAddressNeeded('JMAP: authentication failed')).toBeNull();
  expect(jmapAddressNeeded(null)).toBeNull();
  expect(jmapAddressNeeded(undefined)).toBeNull();
});
