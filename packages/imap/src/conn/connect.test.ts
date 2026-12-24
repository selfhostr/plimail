import { readFileSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { createServer as createTlsServer } from 'node:tls';
import { netMeter } from '@plimail/core';
import { ImapFlow } from 'imapflow';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Connector, idleOptions, type Lookup } from './connect.ts';
import { defaultTimings } from './constants.ts';
import { extractImapError, failureClass } from './errors.ts';
import { asFake, fakeFactory } from './fakeImap.ts';
import { profiles } from './profiles.ts';
import type { ImapCredentials } from './types.ts';

const creds: ImapCredentials = { host: 'imap.example.org', port: 993, secure: true, user: 'u', pass: 'p' };
const publicLookup: Lookup = async () => [{ address: '93.184.216.34', family: 4 }];

function connector(plan: Parameters<typeof fakeFactory>[0] = [], lookup: Lookup = publicLookup) {
  const f = fakeFactory(plan);
  return { ...f, c: new Connector({ factory: f.factory, timings: defaultTimings, lookup }) };
}

describe('idleOptions', () => {
  it('arms IDLE strictly faster than the fastest sync interval', () => {
    expect(defaultTimings.autoIdleDelayMs).toBeLessThan(defaultTimings.minSyncIntervalMs);
    const o = idleOptions(profiles.generic, defaultTimings);
    expect(o).toEqual({ disableAutoIdle: false, autoIdleDelay: 3000, maxIdleTime: 25 * 60_000 });
  });

  it('refuses the trap where a tick cancels the IDLE arming timer forever', () => {
    expect(() => idleOptions(profiles.generic, { ...defaultTimings, autoIdleDelayMs: 15_000 })).toThrow(
      /IDLE never starts/,
    );
  });

  it('uses the profile keepalive', () => {
    expect(idleOptions(profiles.purelymail, defaultTimings).maxIdleTime).toBe(240_000);
  });
});

describe('Connector.open host resolution (INV-18)', () => {
  it('gives up on a resolver that never answers after 15 s, without connecting', async () => {
    vi.useFakeTimers();
    try {
      const { c, created } = connector([], () => new Promise(() => {}));
      const out = c.open(creds, 'pool', profiles.generic).catch((e: unknown) => e);
      await vi.advanceTimersByTimeAsync(14_999);
      let settled = false;
      void out.then(() => {
        settled = true;
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      const err = await out;
      expect((err as Error).name).toBe('TimeoutError');
      expect((err as Error).message).toMatch(/resolution timeout after 15s/);
      expect(created).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('Connector.open', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('connects to the validated address, keeps the hostname for TLS, listens for errors first', async () => {
    const { c, created } = connector();
    await c.open(creds, 'pool', profiles.generic);
    const f = created[0];
    expect(f?.options.host).toBe('93.184.216.34');
    expect(f?.options.servername).toBe('imap.example.org');
    expect(f?.options.tls?.rejectUnauthorized).toBe(true);
    expect(f?.options.disableAutoIdle).toBe(true);
    expect(f?.listenersAtConnect).toContain('error');
  });

  it('only the persistent connection idles; strato opts out of IMAP4rev2 everywhere', async () => {
    const { c, created } = connector();
    await c.open({ ...creds, host: 'imap.strato.de' }, 'persistent', profiles.strato);
    await c.open({ ...creds, host: 'imap.strato.de' }, 'fresh', profiles.strato);
    expect(created[0]?.options).toMatchObject({
      disableAutoIdle: false,
      autoIdleDelay: 3000,
      disableIMAP4rev2: true,
    });
    expect(created[1]?.options).toMatchObject({ disableAutoIdle: true, disableIMAP4rev2: true });
  });

  it('force-closes a connect that hangs and reports a timeout, not a refusal', async () => {
    const { c, created } = connector(['hang']);
    const p = c.open(creds, 'pool', profiles.generic);
    const check = expect(p).rejects.toThrow(/connect timeout/);
    await vi.advanceTimersByTimeAsync(defaultTimings.connectTimeoutMs);
    await check;
    const f = asFake(created[0] as never);
    expect(f.closeCalls).toBe(1);
    expect(f.logoutCalls).toBe(0);
    expect(c.admission.inUse('imap.example.org:993')).toBe(0);
    const err = await p.catch((e: unknown) => e);
    expect(failureClass(extractImapError(err))).toBe('other');
  });

  it('force-closes a client whose login fails', async () => {
    const { c, created } = connector([new Error('Invalid credentials')]);
    await expect(c.open(creds, 'pool', profiles.generic)).rejects.toThrow('Invalid credentials');
    expect(created[0]?.closeCalls).toBe(1);
  });

  it('admits at most 3 handshakes per host at once', async () => {
    const { c, created } = connector(['hang', 'hang', 'hang', 'hang']);
    const opens = ['a', 'a', 'b', 'b'].map((ownerId) =>
      c.open({ ...creds, ownerId }, 'pool', profiles.generic).catch(() => null),
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(created).toHaveLength(3);
    expect(c.admission.waiting('imap.example.org:993', 'b')).toBe(1);
    // the first three time out together, then the fourth gets its slot
    await vi.advanceTimersByTimeAsync(defaultTimings.connectTimeoutMs);
    expect(created).toHaveLength(4);
    await vi.advanceTimersByTimeAsync(defaultTimings.connectTimeoutMs);
    await Promise.all(opens);
  });

  it('a port that never answers, or one user with many accounts, does not keep the others from logging in', async () => {
    const { c, created } = connector([...Array(7).fill('hang')]);
    const open = (ownerId: string, port: number) =>
      c.open({ ...creds, ownerId, port }, 'pool', profiles.generic).catch(() => null);
    const dead = Array.from({ length: 5 }, () => open('greedy', 143));
    const busy = Array.from({ length: 5 }, () => open('greedy', 993));
    await vi.advanceTimersByTimeAsync(0);
    expect(created.map((f) => f.options.port)).toEqual([143, 143, 993, 993]);
    // the third place of the server is still there, and the line behind it is not in the way
    void open('ann', 993);
    await vi.advanceTimersByTimeAsync(0);
    expect(created).toHaveLength(5);
    await vi.advanceTimersByTimeAsync(4 * defaultTimings.connectTimeoutMs);
    await Promise.all([...dead, ...busy]);
    expect(c.admission.inUse('imap.example.org:143')).toBe(0);
  });

  it('after a restart, one user with six accounts at two providers has them all within seconds', async () => {
    const f = fakeFactory();
    const c = new Connector({
      timings: defaultTimings,
      lookup: publicLookup,
      factory: (o) => {
        const client = f.factory(o);
        // a login takes a second
        const connect = client.connect.bind(client);
        client.connect = () => new Promise<void>((r) => setTimeout(r, 1_000)).then(connect);
        return client;
      },
    });
    const from = Date.now();
    const open = (host: string, n: number, kind: 'persistent' | 'pool') =>
      c
        .open({ ...creds, host, user: `${n}`, ownerId: 'ann' }, kind, profiles.generic)
        .then(() => Date.now() - from);
    const providers = ['imap.one.example', 'imap.two.example'];
    // the sessions that bring the mail, then one more each to read it
    const mail = providers.flatMap((h) => [1, 2, 3].map((n) => open(h, n, 'persistent')));
    const more = providers.flatMap((h) => [1, 2, 3].map((n) => open(h, n, 'pool')));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(Math.max(...(await Promise.all(mail)))).toBeLessThanOrEqual(2_000);
    expect(Math.max(...(await Promise.all(more)))).toBeLessThanOrEqual(3_000);
  });

  it('a login that fails gives its place back at once', async () => {
    const { c, created } = connector(['hang', 'hang', new Error('Invalid credentials'), 'ok']);
    const open = (ownerId: string) =>
      c.open({ ...creds, ownerId }, 'pool', profiles.generic).then(
        () => 'ok',
        () => 'failed',
      );
    void open('a');
    void open('a');
    const refused = open('b');
    const next = open('b');
    // no time passes: the third place is free as soon as the server refused
    await vi.advanceTimersByTimeAsync(0);
    expect(created).toHaveLength(4);
    expect(await Promise.all([refused, next])).toEqual(['failed', 'ok']);
    expect(c.admission.inUse('imap.example.org:993')).toBe(2);
    await vi.advanceTimersByTimeAsync(defaultTimings.connectTimeoutMs);
  });

  it('requires STARTTLS and verifies the certificate unless the policy allows insecure TLS', async () => {
    const { c, created } = connector();
    await c.open({ ...creds, port: 143, secure: false, skipTlsVerify: true }, 'pool', profiles.generic);
    expect(created[0]?.options).toMatchObject({ secure: false, doSTARTTLS: true });
    expect(created[0]?.options.tls?.rejectUnauthorized).toBe(true);
    const f = fakeFactory();
    const lax = new Connector({
      factory: f.factory,
      timings: defaultTimings,
      lookup: publicLookup,
      policy: { allowInsecureTls: true },
    });
    await lax.open({ ...creds, port: 143, secure: false, skipTlsVerify: true }, 'pool', profiles.generic);
    expect(f.created[0]?.options.doSTARTTLS).toBeUndefined();
  });

  it('reads a policy function on every open', async () => {
    let policy = { allowPrivateHosts: false };
    const f = fakeFactory();
    const c = new Connector({
      factory: f.factory,
      timings: defaultTimings,
      lookup: async () => [{ address: '10.0.0.5', family: 4 }],
      policy: async () => policy,
    });
    await expect(c.open(creds, 'pool', profiles.generic)).rejects.toThrow(/private address/);
    policy = { allowPrivateHosts: true };
    await c.open(creds, 'pool', profiles.generic);
    expect(f.created).toHaveLength(1);
  });

  it("checks the policy's private hosts against core's list: Teredo, SIIT and NAT64 are refused", async () => {
    const policy = { allowPrivateHosts: false };
    for (const address of ['2001:0:4136:e378:8000:63bf:3fff:fdd2', '::ffff:0:7f00:1', '64:ff9b:1::1:2:3:4']) {
      const f = fakeFactory();
      const c = new Connector({
        factory: f.factory,
        timings: defaultTimings,
        lookup: async () => [{ address, family: 6 }],
        policy: async () => policy,
      });
      await expect(c.open(creds, 'pool', profiles.generic)).rejects.toThrow(/private address/);
      expect(f.created).toHaveLength(0);
    }
  });

  it('refuses private addresses unless the policy allows them', async () => {
    const priv = connector([], async () => [{ address: '10.0.0.5', family: 4 }]);
    await expect(priv.c.open(creds, 'pool', profiles.generic)).rejects.toThrow(/private address/);
    // The ranges come from core: documentation, 6to4, NAT64, Teredo and SIIT forms are refused like the
    // private ones. The list imap kept before let Teredo and SIIT through.
    for (const address of [
      '192.0.2.1',
      '2002:a9fe:a9fe::1',
      '64:ff9b::5db8:d822',
      '2001:0:4136:e378:8000:63bf:3fff:fdd2',
      '::ffff:0:7f00:1',
      'not-an-ip',
    ]) {
      const blocked = connector([], async () => [{ address, family: address.includes(':') ? 6 : 4 }]);
      await expect(blocked.c.open(creds, 'pool', profiles.generic)).rejects.toThrow(/private address/);
      expect(blocked.created).toHaveLength(0);
    }
    const f = fakeFactory();
    const lab = new Connector({
      factory: f.factory,
      timings: defaultTimings,
      policy: { allowInsecureTls: true, allowPrivateHosts: true },
    });
    await lab.open(
      { ...creds, host: '127.0.0.1', secure: false, skipTlsVerify: true },
      'pool',
      profiles.generic,
    );
    expect(f.created[0]?.options.tls?.rejectUnauthorized).toBe(false);
  });

  it('never connects to a cloud metadata address, private hosts allowed or not', async () => {
    const f = fakeFactory();
    const c = new Connector({
      factory: f.factory,
      timings: defaultTimings,
      policy: { allowPrivateHosts: true },
      lookup: async () => [{ address: '169.254.169.254', family: 4 }],
    });
    await expect(c.open(creds, 'pool', profiles.generic)).rejects.toThrow(/not a mail server address/);
    expect(f.created).toHaveLength(0);
  });

  it('retries once over IPv4 when IPv6 times out', async () => {
    const dual: Lookup = async () => [
      { address: '2606:2800:220:1::1', family: 6 },
      { address: '93.184.216.34', family: 4 },
    ];
    const { c, created } = connector(['hang', 'ok'], dual);
    const p = c.open(creds, 'pool', profiles.generic);
    await vi.advanceTimersByTimeAsync(defaultTimings.connectTimeoutMs);
    await p;
    expect(created.map((f) => f.options.host)).toEqual(['2606:2800:220:1::1', '93.184.216.34']);
  });

  it('does not retry over IPv4 on a refusal', async () => {
    const dual: Lookup = async () => [
      { address: '2606:2800:220:1::1', family: 6 },
      { address: '93.184.216.34', family: 4 },
    ];
    const refusal = Object.assign(new Error('Command failed'), {
      responseText: '[LIMIT] Login timeout, try again',
    });
    const { c, created } = connector([refusal], dual);
    await expect(c.open(creds, 'pool', profiles.generic)).rejects.toThrow();
    expect(created).toHaveLength(1);
  });
});

/** A minimal IMAP server without STARTTLS: records every command line and answers OK. */
function answerImap(sock: Socket, commands: string[]): void {
  sock.write('* OK [CAPABILITY IMAP4rev1 AUTH=PLAIN] ready\r\n');
  let buf = '';
  sock.on('data', (d) => {
    buf += d.toString('latin1');
    for (let i = buf.indexOf('\r\n'); i >= 0; i = buf.indexOf('\r\n')) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 2);
      commands.push(line);
      const [tag, cmd = ''] = line.split(' ');
      const verb = cmd.toUpperCase();
      if (verb === 'CAPABILITY') sock.write(`* CAPABILITY IMAP4rev1 AUTH=PLAIN\r\n${tag} OK done\r\n`);
      else if (verb === 'LOGOUT') sock.end(`* BYE\r\n${tag} OK bye\r\n`);
      else sock.write(`${tag} OK done\r\n`);
    }
  });
  sock.on('error', () => {});
}

const sentCredentials = (commands: string[]) =>
  commands.some((c) => /\b(LOGIN|AUTHENTICATE)\b/i.test(c) || c.includes('secret-password'));

describe('Connector.open against a server whose STARTTLS was stripped', () => {
  // What a man in the middle leaves: a cleartext greeting and capabilities without STARTTLS.
  async function strippedServer(): Promise<{ server: Server; port: number; commands: string[] }> {
    const commands: string[] = [];
    const server = createServer((sock) => answerImap(sock, commands));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    return { server, port: (server.address() as { port: number }).port, commands };
  }

  const open = (port: number, allowInsecureTls: boolean) =>
    new Connector({
      factory: (o) => new ImapFlow(o),
      timings: defaultTimings,
      policy: { allowPrivateHosts: true, allowInsecureTls },
    }).open(
      { host: '127.0.0.1', port, secure: false, user: 'u', pass: 'secret-password' },
      'pool',
      profiles.generic,
      { timeoutMs: 5000 },
    );

  it('never sends the password in clear without the insecure-TLS policy', async () => {
    const { server, port, commands } = await strippedServer();
    try {
      await expect(open(port, false)).rejects.toThrow(/STARTTLS/);
      expect(sentCredentials(commands)).toBe(false);
    } finally {
      server.close();
    }
  });

  // The same server under a public address: the client is only told where to dial.
  const openPublic = (port: number, more: Partial<ImapCredentials>) =>
    new Connector({
      factory: (o) => new ImapFlow({ ...o, host: '127.0.0.1' }),
      timings: defaultTimings,
      policy: { allowPrivateHosts: true, allowInsecureTls: true },
      lookup: async () => [{ address: '93.184.216.34', family: 4 }],
    }).open(
      { host: 'imap.provider.test', port, secure: false, user: 'u', pass: 'secret-password', ...more },
      'pool',
      profiles.generic,
      { timeoutMs: 5000 },
    );

  it("does not send a public provider's password in clear because the admin allows insecure TLS", async () => {
    const { server, port, commands } = await strippedServer();
    try {
      await expect(openPublic(port, {})).rejects.toThrow(/offers no encryption \(STARTTLS\)/);
      expect(sentCredentials(commands)).toBe(false);
      // the account's own choice, on top of the admin's
      (await openPublic(port, { skipTlsVerify: true })).close();
      expect(sentCredentials(commands)).toBe(true);
    } finally {
      server.close();
    }
  });

  it('never sends the token of a provider sign-in in clear', async () => {
    const { server, port, commands } = await strippedServer();
    try {
      const oauth = { oauthProvider: 'google' as const, accessToken: 'secret-password', skipTlsVerify: true };
      await expect(openPublic(port, oauth)).rejects.toThrow(/STARTTLS/);
      expect(sentCredentials(commands)).toBe(false);
    } finally {
      server.close();
    }
  });

  it('logs in over a cleartext server of the local network only when the admin allows insecure TLS', async () => {
    const { server, port, commands } = await strippedServer();
    try {
      const client = await open(port, true);
      client.close();
      expect(sentCredentials(commands)).toBe(true);
    } finally {
      server.close();
    }
  });
});

describe('Connector.open against a server with a self-signed certificate', () => {
  const cert = readFileSync(new URL('./fixtures/test-cert.pem', import.meta.url));
  const key = readFileSync(new URL('./fixtures/test-key.pem', import.meta.url));

  async function selfSignedServer(): Promise<{ server: Server; port: number; commands: string[] }> {
    const commands: string[] = [];
    const server = createTlsServer({ cert, key }, (sock) => answerImap(sock, commands));
    server.on('tlsClientError', () => {});
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    return { server, port: (server.address() as { port: number }).port, commands };
  }

  const open = (port: number, allowInsecureTls: boolean, skipTlsVerify: boolean) =>
    new Connector({
      factory: (o) => new ImapFlow(o),
      timings: defaultTimings,
      policy: { allowPrivateHosts: true, allowInsecureTls },
    }).open(
      { host: '127.0.0.1', port, secure: true, skipTlsVerify, user: 'u', pass: 'secret-password' },
      'pool',
      profiles.generic,
      { timeoutMs: 5000 },
    );

  it.each([
    ['the account asks to skip the check but the admin does not allow insecure TLS', false, true],
    ['the admin allows insecure TLS but the account does not skip the check', true, false],
  ])('refuses the certificate when %s', async (_why, allowInsecureTls, skipTlsVerify) => {
    const { server, port, commands } = await selfSignedServer();
    try {
      await expect(open(port, allowInsecureTls, skipTlsVerify)).rejects.toThrow();
      expect(commands).toEqual([]);
    } finally {
      server.close();
    }
  });

  it('logs in when both the admin policy and the account skip the check', async () => {
    const { server, port, commands } = await selfSignedServer();
    try {
      const client = await open(port, true, true);
      client.close();
      expect(sentCredentials(commands)).toBe(true);
    } finally {
      server.close();
    }
  });
});

describe('Connector.open net meter', () => {
  it('counts the connection and every command imapflow sends through exec', async () => {
    const sent: string[] = [];
    const fake = {
      on() {},
      async exec(command: string) {
        sent.push(command);
        return {};
      },
      async connect() {
        await fake.exec('CAPABILITY');
        await fake.exec('LOGIN');
      },
      close() {},
    };
    const factory = () => fake as unknown as ImapFlow;
    const c = new Connector({ factory, timings: defaultTimings, lookup: publicLookup });
    netMeter.summary(true);
    const client = await c.open(creds, 'pool', profiles.generic, { accountId: 'acc-12345678-rest' });
    await (client as unknown as { exec(c: string): Promise<unknown> }).exec('STATUS');
    expect(sent).toEqual(['CAPABILITY', 'LOGIN', 'STATUS']);
    expect(netMeter.summary(true).scopes.imap).toEqual({
      'imap.example.org/acc-1234': { 'connect:pool': 1, CAPABILITY: 1, LOGIN: 1, STATUS: 1 },
    });
  });
});
