import { describe, expect, it } from 'vitest';
import { defaultAliases, recordedLabUser } from './har.ts';
import type { Entry } from './types.ts';

const entry = (requestBody?: Entry['requestBody'], responseBody?: Entry['responseBody']): Entry => ({
  method: 'POST',
  url: '/api/accounts',
  status: 200,
  ...(requestBody !== undefined ? { requestBody } : {}),
  ...(responseBody !== undefined ? { responseBody } : {}),
});

describe('recordedLabUser', () => {
  it('reads the lab mailbox the journey added as its account', () => {
    expect(
      recordedLabUser([
        entry({ username: 'e2e' }),
        entry({ email_address: 'u3@lab.test' }, { email_address: 'u3@lab.test' }),
        entry(undefined, { from_email: 'boss@lab.test' }),
      ]),
    ).toBe('u3');
    expect(recordedLabUser([entry(undefined, [{ email: 'u6@lab.test' }])])).toBe('u6');
  });

  it('is undefined without a lab mailbox', () => {
    expect(recordedLabUser([entry({ to: ['boss@lab.test'] }), entry()])).toBeUndefined();
  });
});

describe('defaultAliases', () => {
  it('reads the replay mailbox as the recorded one', () => {
    expect(defaultAliases('u7', 'u3')).toBe('u7=u3');
    expect(defaultAliases('u7', 'u6')).toBe('u7=u6');
  });

  it('is empty when both used the same mailbox or the recording names none', () => {
    expect(defaultAliases('u6', 'u6')).toBe('');
    expect(defaultAliases('u7', undefined)).toBe('');
  });
});
