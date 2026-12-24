import { describe, expect, it } from 'vitest';
import { discoverSession } from './discovery.ts';
import { JmapDiscoveryError, JmapTransportError } from './errors.ts';
import { reply } from './testing.ts';
import type { JmapHttpRequest, JmapTransport } from './transport.ts';

/** A transport answering by URL; records every request. */
function routes(table: Record<string, () => ReturnType<typeof reply>>) {
  const seen: JmapHttpRequest[] = [];
  const transport: JmapTransport = async (req) => {
    seen.push(req);
    const r = table[req.url.toString()];
    if (!r) throw new JmapTransportError('network', 'host not found');
    return r();
  };
  return { seen, transport };
}

describe('discoverSession', () => {
  it('follows the well-known redirects without credentials, to the URL that asks for them', async () => {
    const { seen, transport } = routes({
      'https://example.test/.well-known/jmap': () =>
        reply({ status: 301, headers: { location: 'https://api.example.test/.well-known/jmap' } }),
      'https://api.example.test/.well-known/jmap': () =>
        reply({ status: 307, headers: { location: '/jmap/session' } }),
      'https://api.example.test/jmap/session': () => reply({ status: 401 }),
    });
    expect(await discoverSession({ email: 'me@Example.test' }, { transport })).toEqual({
      sessionUrl: 'https://api.example.test/jmap/session',
      source: 'well-known',
    });
    expect(seen.every((r) => !('Authorization' in r.headers))).toBe(true);
  });

  it('tries the SRV target first, then the domain when it does not answer', async () => {
    const { seen, transport } = routes({
      'https://example.test/.well-known/jmap': () => reply({ status: 401 }),
    });
    const resolveSrv = async () => [{ name: 'jmap.example.test.', port: 8443, priority: 1, weight: 1 }];
    expect(await discoverSession({ email: 'me@example.test' }, { transport, resolveSrv })).toMatchObject({
      source: 'well-known',
    });
    expect(seen.map((r) => r.url.toString())).toEqual([
      'https://jmap.example.test:8443/.well-known/jmap',
      'https://example.test/.well-known/jmap',
    ]);
    const srvOk = routes({ 'https://jmap.example.test:8443/.well-known/jmap': () => reply({ status: 401 }) });
    expect(
      await discoverSession({ email: 'me@example.test' }, { transport: srvOk.transport, resolveSrv }),
    ).toEqual({
      sessionUrl: 'https://jmap.example.test:8443/.well-known/jmap',
      source: 'srv',
    });
  });

  it('says when only DNS names a server outside the domain', async () => {
    const { transport } = routes({
      'https://jmap.other.test/.well-known/jmap': () => reply({ status: 401 }),
    });
    const resolveSrv = async () => [{ name: 'jmap.other.test', port: 443, priority: 1, weight: 1 }];
    expect(await discoverSession({ email: 'me@example.test' }, { transport, resolveSrv })).toEqual({
      sessionUrl: 'https://jmap.other.test/.well-known/jmap',
      source: 'srv',
      unconfirmed: true,
    });
    // the domain's own server says so over TLS: that is proof
    const redirected = routes({
      'https://example.test/.well-known/jmap': () =>
        reply({ status: 302, headers: { location: 'https://jmap.other.test/session' } }),
      'https://jmap.other.test/session': () => reply({ status: 401 }),
    });
    expect(await discoverSession({ email: 'me@example.test' }, { transport: redirected.transport })).toEqual({
      sessionUrl: 'https://jmap.other.test/session',
      source: 'well-known',
    });
  });

  it('never follows a redirect from https to http', async () => {
    const { transport } = routes({
      'https://mail.test/.well-known/jmap': () =>
        reply({ status: 302, headers: { location: 'http://mail.test/session' } }),
      'http://mail.test/session': () => reply({ status: 401 }),
    });
    await expect(discoverSession({ url: 'mail.test' }, { transport })).rejects.toThrow(/without encryption/);
  });

  it('a typed URL wins; a bare origin gets the well-known path', async () => {
    const { transport } = routes({ 'https://mail.test/.well-known/jmap': () => reply({ status: 200 }) });
    expect(await discoverSession({ email: 'me@x.test', url: 'mail.test' }, { transport })).toEqual({
      sessionUrl: 'https://mail.test/.well-known/jmap',
      source: 'url',
    });
  });

  it('fails with JmapDiscoveryError when nothing answers, or on a redirect loop', async () => {
    await expect(
      discoverSession({ email: 'me@none.test' }, { transport: routes({}).transport }),
    ).rejects.toBeInstanceOf(JmapDiscoveryError);
    const loop = routes({
      'https://loop.test/.well-known/jmap': () =>
        reply({ status: 302, headers: { location: '/.well-known/jmap' } }),
    });
    await expect(discoverSession({ email: 'me@loop.test' }, { transport: loop.transport })).rejects.toThrow(
      /too many redirects/,
    );
  });
});
