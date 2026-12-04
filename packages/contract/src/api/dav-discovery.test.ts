import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DavDiscoverBody, davDiscoveryRoutes } from './dav-discovery.ts';

const specFile = readFileSync(new URL('../../../../specs/api/dav-discovery.md', import.meta.url), 'utf8');
const anchors = new Set(
  specFile
    .split('\n')
    .filter((l) => l.startsWith('## '))
    .map((l) =>
      l
        .slice(3)
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9 _-]/g, '')
        .replace(/ /g, '-'),
    ),
);

describe('dav-discovery contract', () => {
  it('has unique route ids pointing at existing spec anchors', () => {
    const ids = davDiscoveryRoutes.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const route of davDiscoveryRoutes) {
      const [file, anchor] = route.spec.split('#');
      expect(file).toBe('specs/api/dav-discovery.md');
      expect(anchors.has(anchor ?? ''), `${route.id} -> ${route.spec}`).toBe(true);
    }
  });

  it('accepts a realistic answer and both kinds of request', () => {
    const [route] = davDiscoveryRoutes;
    const answer = {
      caldav: {
        serverUrl: 'https://cloud.example.org/remote.php/dav/',
        source: 'well-known',
        provider: null,
      },
      carddav: { serverUrl: 'https://dav.mailbox.org/', source: 'provider', provider: 'mailbox.org' },
      suggestions: [],
      authFailed: false,
    };
    expect(route.responses[200].safeParse(answer).success).toBe(true);
    expect(
      route.responses[200].safeParse({
        caldav: null,
        carddav: null,
        suggestions: [{ kind: 'caldav', serverUrl: 'https://dav.hoster.net/dav/', host: 'dav.hoster.net' }],
        authFailed: true,
      }).success,
    ).toBe(true);
    expect(
      route.responses[200].safeParse({ ...answer, caldav: { serverUrl: 'x', source: 'dns' } }).success,
    ).toBe(false);
    expect(DavDiscoverBody.safeParse({ accountId: '5b0b8f0e-1111-4222-8333-444455556666' }).success).toBe(
      true,
    );
    expect(
      DavDiscoverBody.safeParse({ email: 'ann@example.org', username: 'ann', password: 'pw' }).success,
    ).toBe(false);
  });
});
