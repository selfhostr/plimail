import { describe, expect, it } from 'vitest';
import { type ImapProbeClient, probeImapLogin } from './probe.ts';

function fake(connect: () => Promise<void>) {
  const state = { loggedOut: false, closed: false };
  const client = {
    connect,
    logout: async () => {
      state.loggedOut = true;
    },
    on: () => {},
    close: () => {
      state.closed = true;
    },
  } as unknown as ImapProbeClient;
  return { state, create: () => client };
}

describe('probeImapLogin', () => {
  it('logs in, logs out and closes', async () => {
    const f = fake(async () => {});
    expect(await probeImapLogin({ host: '203.0.113.5', port: 993 }, 1000, f.create)).toEqual({ ok: true });
    expect(f.state).toEqual({ loggedOut: true, closed: true });
  });

  it('reports an authentication failure and closes', async () => {
    const f = fake(async () => {
      throw Object.assign(new Error('Command failed'), { authenticationFailed: true });
    });
    const r = await probeImapLogin({ host: '203.0.113.5', port: 993 }, 1000, f.create);
    expect(r).toMatchObject({ ok: false, authFailure: true, timedOut: false });
    expect(f.state.closed).toBe(true);
  });

  it('gives up after the bound and closes the socket', async () => {
    const f = fake(() => new Promise(() => {}));
    const r = await probeImapLogin({ host: '203.0.113.5', port: 993 }, 20, f.create);
    expect(r).toMatchObject({ ok: false, timedOut: true, authFailure: false });
    expect(f.state.closed).toBe(true);
  });
});
