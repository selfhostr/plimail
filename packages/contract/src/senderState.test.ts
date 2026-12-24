import { expect, it } from 'vitest';
import { senderState } from './senderState.ts';

it('tells a failure the server reported from a server that said nothing', () => {
  expect(senderState(true, false)).toBe('verified');
  expect(senderState(false, true)).toBe('failed');
  expect(senderState(false, false)).toBe('unknown');
  // A row from before the failure was kept, one not looked at, and an older server.
  expect(senderState(false, null)).toBe('unknown');
  expect(senderState(null, null)).toBe('unknown');
  expect(senderState(undefined, undefined)).toBe('unknown');
});
