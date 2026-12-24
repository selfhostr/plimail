import { expect, it } from 'vitest';
import { plainTextAllowed } from './mailTls.ts';

it('allows plain text only with the admin setting and the account choice or a local server', () => {
  const on = { allowInsecureTls: true };
  expect(plainTextAllowed({}, { skipTlsVerify: true }, ['192.168.1.5'])).toBe(false);
  expect(plainTextAllowed(on, {}, ['93.184.216.34'])).toBe(false);
  expect(plainTextAllowed(on, {}, [])).toBe(false);
  expect(plainTextAllowed(on, {}, ['192.168.1.5', '93.184.216.34'])).toBe(false);
  expect(plainTextAllowed(on, {}, ['192.168.1.5', 'fd00::1'])).toBe(true);
  expect(plainTextAllowed(on, { skipTlsVerify: true }, ['93.184.216.34'])).toBe(true);
});
