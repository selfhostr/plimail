import { describe, expect, it } from 'vitest';
import { JmapTransportError } from './errors.ts';
import { checkedAddress, guardedTransport } from './transport.ts';

const req = (url: string) => ({
  method: 'GET' as const,
  url: new URL(url),
  headers: {},
  signal: AbortSignal.timeout(1000),
});
const neverResolve = async () => {
  throw new Error('no DNS in unit tests');
};

describe('checkedAddress', () => {
  it('refuses private literals and names resolving to private addresses, unless the policy allows them', async () => {
    await expect(checkedAddress(new URL('https://127.0.0.1/'), {})).rejects.toMatchObject({
      reason: 'blocked',
    });
    await expect(checkedAddress(new URL('https://[::1]/'), {})).rejects.toMatchObject({ reason: 'blocked' });
    const resolve = async () => [
      { address: '93.184.216.34', family: 4 as const },
      { address: '10.0.0.5', family: 4 as const },
    ];
    await expect(checkedAddress(new URL('https://mixed.test/'), {}, resolve)).rejects.toMatchObject({
      reason: 'blocked',
    });
    expect(await checkedAddress(new URL('https://127.0.0.1/'), { allowPrivateHosts: true })).toEqual({
      address: '127.0.0.1',
      family: 4,
    });
    expect(
      await checkedAddress(new URL('https://mixed.test/'), { allowPrivateHosts: true }, resolve),
    ).toEqual({
      address: '93.184.216.34',
      family: 4,
    });
  });
});

describe('guardedTransport', () => {
  it('refuses plain HTTP unless insecure servers are allowed, and credentials in the URL', async () => {
    const t = guardedTransport({ policy: {}, resolve: neverResolve });
    const http = await t(req('http://93.184.216.34/')).catch((e) => e);
    expect(http).toBeInstanceOf(JmapTransportError);
    expect(http.reason).toBe('protocol');
    await expect(t(req('https://u:p@93.184.216.34/'))).rejects.toMatchObject({ reason: 'protocol' });
    await expect(t(req('https://10.1.2.3/'))).rejects.toMatchObject({ reason: 'blocked' });
  });

  it('reads the policy before every request', async () => {
    let policy = { allowPrivateHosts: false };
    const t = guardedTransport({ policy: async () => policy, resolve: neverResolve });
    await expect(t(req('https://10.1.2.3/'))).rejects.toMatchObject({ reason: 'blocked' });
    policy = { allowPrivateHosts: true };
    // allowed now: it goes as far as connecting, which fails on a closed port
    const err = await t({ ...req('https://127.0.0.1:1/'), signal: AbortSignal.timeout(2000) }).catch(
      (e) => e,
    );
    expect(err).toMatchObject({ reason: expect.stringMatching(/network|timeout/) });
  });
});
