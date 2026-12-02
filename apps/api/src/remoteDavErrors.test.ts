import { describe, expect, it } from 'vitest';
import { unreachableAnswer } from './remoteDavErrors.ts';

describe('unreachableAnswer', () => {
  it('gives one sentence for a refusal, a reset or a timeout, without the socket reason', () => {
    for (const m of [
      'Could not reach the CardDAV server: connect ECONNREFUSED 93.184.216.34:22',
      'Could not reach the CardDAV server: read ECONNRESET',
      'CardDAV server did not respond (timed out)',
    ]) {
      expect(unreachableAnswer(m)).toBe('Could not reach the CardDAV server');
    }
    expect(unreachableAnswer('Could not reach the CalDAV server: connect ECONNREFUSED 1.2.3.4:5')).toBe(
      'Could not reach the CalDAV server',
    );
    expect(unreachableAnswer('CalDAV server did not respond (timed out)')).toBe(
      'Could not reach the CalDAV server',
    );
  });

  it('leaves every other message alone', () => {
    expect(unreachableAnswer('Invalid credentials')).toBeNull();
    expect(unreachableAnswer('The server does not support CardDAV')).toBeNull();
  });
});
