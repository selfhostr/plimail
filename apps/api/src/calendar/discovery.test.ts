import { describe, expect, it } from 'vitest';
import type { DiscoveryDns } from '../accounts/autodiscover.ts';
import { ConnectionPolicy } from '../accounts/support.ts';
import { createCaldavDiscovery } from './discovery.ts';

const none = async () => [];
function dnsWith(over: Partial<DiscoveryDns> = {}): DiscoveryDns {
  return { resolveSrv: none, resolveMx: none, resolveTxt: none, resolve4: none, resolve6: none, ...over };
}

function setup(opts: { dns?: Partial<DiscoveryDns>; docs?: Record<string, string>; blocked?: string[] }) {
  const fetched: string[] = [];
  const caldavUrlFor = createCaldavDiscovery(
    {
      discoveryDns: dnsWith(opts.dns),
      fetchText: async (url) => {
        fetched.push(url);
        return opts.docs?.[url] ?? null;
      },
      policy: new ConnectionPolicy(async () => ({
        allowPrivateHosts: false,
        allowNonstandardPorts: false,
        allowInsecureTls: false,
      })),
      allowAnyPort: false,
    },
    async (host) => (opts.blocked?.includes(host) ? 'blocked' : null),
  );
  return { caldavUrlFor, fetched };
}

const imapSrv = {
  resolveSrv: async (n: string) =>
    n === '_imaps._tcp.example.org' ? [{ name: 'imap.example.org', port: 993, priority: 0, weight: 0 }] : [],
};

const autoconfig = (caldav: string) => `<clientConfig><emailProvider id="example.org">
  <incomingServer type="imap"><hostname>imap.example.org</hostname><port>993</port><socketType>SSL</socketType></incomingServer>
  <calendar type="caldav"><serverURL>${caldav}</serverURL></calendar>
</emailProvider></clientConfig>`;

describe('caldavUrlFor', () => {
  it('reads the CalDAV server from the _caldavs SRV record and its path TXT', async () => {
    const { caldavUrlFor } = setup({
      dns: {
        resolveSrv: async (n) =>
          n === '_caldavs._tcp.example.org'
            ? [{ name: 'dav.example.org', port: 8443, priority: 0, weight: 0 }]
            : [],
        resolveTxt: async () => [['path=/dav/']],
      },
    });
    expect(await caldavUrlFor('ann@example.org', { allowPrivate: false })).toEqual({
      url: 'https://dav.example.org:8443/dav/',
      fromSrv: true,
    });
  });

  it('prefers the autoconfig document and fills its placeholders', async () => {
    const { caldavUrlFor, fetched } = setup({
      dns: {
        resolveSrv: async (n) =>
          n === '_caldavs._tcp.example.org'
            ? [{ name: 'srv.example.org', port: 443, priority: 0, weight: 0 }]
            : [],
      },
      docs: {
        'https://autoconfig.example.org/mail/config-v1.1.xml': autoconfig(
          'https://cal.example.org/%EMAILLOCALPART%/',
        ),
      },
    });
    expect(await caldavUrlFor('ann@example.org', { allowPrivate: false })).toEqual({
      url: 'https://cal.example.org/ann/',
      fromSrv: false,
    });
    expect(fetched.every((u) => u.startsWith('https://'))).toBe(true);
  });

  it('is null when nothing is published', async () => {
    const { caldavUrlFor } = setup({ dns: imapSrv });
    expect(await caldavUrlFor('ann@example.org', { allowPrivate: false })).toBeNull();
  });

  it('is null for an address that is not one, and never throws on a failing DNS', async () => {
    const boom = async () => {
      throw new Error('SERVFAIL');
    };
    const { caldavUrlFor } = setup({ dns: { resolveSrv: boom, resolveMx: boom, resolveTxt: boom } });
    expect(await caldavUrlFor('nobody', { allowPrivate: false })).toBeNull();
    expect(await caldavUrlFor('ann@example.org', { allowPrivate: false })).toBeNull();
  });

  it('drops plaintext and non-public servers, and a host the transport refuses', async () => {
    const doc = (u: string) => ({ 'https://autoconfig.example.org/mail/config-v1.1.xml': autoconfig(u) });
    const plain = setup({ docs: doc('http://dav.example.org/') });
    expect(await plain.caldavUrlFor('ann@example.org', { allowPrivate: true })).toBeNull();
    const blocked = setup({ docs: doc('https://10.0.0.5/dav/'), blocked: ['10.0.0.5'] });
    expect(await blocked.caldavUrlFor('ann@example.org', { allowPrivate: false })).toBeNull();
    const srvPrivate = setup({
      dns: { resolveSrv: async () => [{ name: 'localhost', port: 443, priority: 0, weight: 0 }] },
    });
    expect(await srvPrivate.caldavUrlFor('ann@example.org', { allowPrivate: false })).toBeNull();
  });

  it('has no CalDAV to offer for a provider with its own sign-in', async () => {
    const { caldavUrlFor } = setup({
      dns: {
        resolveMx: async () => [{ exchange: 'aspmx.l.google.com', priority: 1 }],
        resolveSrv: async (n) =>
          n === '_caldavs._tcp.example.org'
            ? [{ name: 'dav.example.org', port: 443, priority: 0, weight: 0 }]
            : [],
      },
    });
    expect(await caldavUrlFor('ann@example.org', { allowPrivate: false })).toBeNull();
  });
});
