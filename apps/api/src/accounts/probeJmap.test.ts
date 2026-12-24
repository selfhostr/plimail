import type { JmapHttpRequest, JmapTransport } from '@plimail/jmap';
import { expect, it } from 'vitest';
import { createAccountProber, type JmapProbeTarget } from './probe.ts';

const POLICY = { allowPrivateHosts: false, allowInsecureTls: false, allowNonstandardPorts: false };
const target: JmapProbeTarget = {
  url: null,
  email: 'me@example.org',
  auth: { type: 'basic', username: 'me@example.org', password: 'secret' },
};

function setup(answers: Record<string, { status: number; location?: string }>) {
  const seen: JmapHttpRequest[] = [];
  const transport: JmapTransport = async (req) => {
    seen.push(req);
    const a = answers[req.url.toString()] ?? { status: 404 };
    return {
      status: a.status,
      headers: new Headers(a.location ? { location: a.location } : {}),
      body: (async function* () {})(),
      cancel: () => {},
    };
  };
  const prober = createAccountProber({
    jmapTransport: () => transport,
    resolveSrv: async () => [{ name: 'jmap.other.test', port: 443, priority: 1, weight: 1 }],
  });
  const signedIn = () => seen.filter((r) => 'Authorization' in r.headers).map((r) => r.url.host);
  return { prober, signedIn };
}

it('sends nothing to a server only DNS names, then signs in once the user gives its address', async () => {
  const found = 'https://jmap.other.test/.well-known/jmap';
  const { prober, signedIn } = setup({ [found]: { status: 401 } });
  const r = await prober.jmap(target, POLICY, 1000);
  expect(r).toMatchObject({
    probe: { ok: false, code: 'connection' },
    sessionUrl: found,
    jmapAccountId: null,
  });
  expect(r.probe.ok === false && r.probe.error).toContain(found);
  expect(signedIn()).toEqual([]);
  await prober.jmap({ ...target, url: found }, POLICY, 1000);
  expect(signedIn()).toEqual(['jmap.other.test']);
});

it('keeps stored credentials on their own host when the address redirects', async () => {
  const { prober, signedIn } = setup({
    'https://jmap.example.org/session': { status: 302, location: 'https://other.test/session' },
    'https://other.test/session': { status: 401 },
  });
  const url = 'https://jmap.example.org/session';
  const r = await prober.jmap({ ...target, url, onlyHost: 'jmap.example.org' }, POLICY, 1000);
  expect(r.probe).toMatchObject({ ok: false });
  expect(signedIn()).toEqual([]);
  // typed again: the user means this server
  await prober.jmap({ ...target, url }, POLICY, 1000);
  expect(signedIn()).toEqual(['other.test']);
});
