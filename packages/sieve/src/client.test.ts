import { readFileSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { TLSSocket } from 'node:tls';
import { afterEach, describe, expect, it } from 'vitest';
import { type ManageSieveOptions, openManageSieve, withManageSieve } from './client.ts';
import { SieveError } from './errors.ts';

const cert = readFileSync(new URL('./fixtures/test-cert.pem', import.meta.url));
const key = readFileSync(new URL('./fixtures/test-key.pem', import.meta.url));

const CAPS_PLAIN =
  '"IMPLEMENTATION" "Fake"\r\n"SIEVE" "fileinto vacation"\r\n"STARTTLS"\r\n"VERSION" "1.0"\r\nOK "Ready"\r\n';
const CAPS_TLS =
  '"IMPLEMENTATION" "Fake"\r\n"SIEVE" "fileinto vacation"\r\n"SASL" "PLAIN"\r\n"VERSION" "1.0"\r\nOK "TLS ok"\r\n';

type Conn = { socket: Socket; tls: boolean; send: (s: string) => void };
/** Answers one command (literals already read in); return false to stay silent. */
type Handler = (cmd: string, conn: Conn) => string | false | undefined;

type Fake = {
  port: number;
  commands: Array<{ cmd: string; tls: boolean }>;
  server: Server;
};

const servers: Server[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) await new Promise((r) => s.close(r));
});

/** A ManageSieve server on 127.0.0.1 that reads commands with literals and replies via `handler`. */
async function fake(
  opts: { greeting?: string; implicit?: boolean; afterStartTls?: string; handler?: Handler } = {},
): Promise<Fake> {
  const commands: Fake['commands'] = [];
  const server = createServer((raw) => {
    raw.on('error', () => {});
    const conn: Conn = { socket: raw, tls: false, send: (s) => conn.socket.write(s) };
    let buf = Buffer.alloc(0);
    const onData = (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      for (;;) {
        // a command line, with any {n+} literals inlined
        let pos = 0;
        let complete = false;
        for (;;) {
          const nl = buf.indexOf('\r\n', pos);
          if (nl === -1) break;
          const m = /\{(\d+)\+?\}$/.exec(buf.subarray(pos, nl).toString('latin1'));
          if (!m) {
            pos = nl + 2;
            complete = true;
            break;
          }
          pos = nl + 2 + Number(m[1]);
          if (pos > buf.length) break;
        }
        if (!complete) return;
        const cmd = buf.subarray(0, pos - 2).toString('utf8');
        buf = buf.subarray(pos);
        commands.push({ cmd, tls: conn.tls });
        const verb = cmd.split(' ')[0]?.toUpperCase();
        if (verb === 'STARTTLS') {
          conn.socket.off('data', onData);
          conn.send(`OK "Begin TLS"\r\n${opts.afterStartTls ?? ''}`);
          const secure = new TLSSocket(conn.socket, { isServer: true, cert, key });
          secure.on('error', () => {});
          secure.on('secure', () => {
            conn.socket = secure;
            conn.tls = true;
            secure.write(CAPS_TLS);
          });
          secure.on('data', onData);
          return;
        }
        const reply = opts.handler?.(cmd, conn);
        if (reply === false) continue;
        if (reply !== undefined) conn.send(reply);
        else if (verb === 'AUTHENTICATE') conn.send('OK "Logged in"\r\n');
        else if (verb === 'CAPABILITY') conn.send(conn.tls || opts.implicit ? CAPS_TLS : CAPS_PLAIN);
        else if (verb === 'LOGOUT') {
          conn.send('OK "Bye"\r\n');
          conn.socket.end();
        } else conn.send('OK\r\n');
      }
    };
    if (opts.implicit) {
      const secure = new TLSSocket(raw, { isServer: true, cert, key });
      secure.on('error', () => {});
      conn.socket = secure;
      conn.tls = true;
      secure.on('data', onData);
      secure.on('secure', () => secure.write(opts.greeting ?? CAPS_TLS));
    } else {
      raw.on('data', onData);
      raw.write(opts.greeting ?? CAPS_PLAIN);
    }
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('no port');
  return { port: addr.port, commands, server };
}

const base = (port: number, extra: Partial<ManageSieveOptions> = {}): ManageSieveOptions => ({
  host: 'localhost',
  port,
  user: 'u1',
  pass: 'p"w\\d',
  policy: { allowPrivateHosts: true },
  ca: cert,
  lookup: async () => [{ address: '127.0.0.1', family: 4 }],
  timeoutMs: 2000,
  ...extra,
});

const codeOf = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (err) {
    expect(err).toBeInstanceOf(SieveError);
    return (err as SieveError).code;
  }
  throw new Error('expected a SieveError');
};

describe('openManageSieve', () => {
  it('upgrades with STARTTLS, re-reads the capabilities, and sends the password only over TLS', async () => {
    const f = await fake();
    const session = await openManageSieve(base(f.port));
    expect(session.capabilities.sasl).toEqual(['PLAIN']);
    const auth = f.commands.find((c) => c.cmd.startsWith('AUTHENTICATE'));
    expect(auth?.tls).toBe(true);
    const token = /"([^"]+)"$/.exec(auth?.cmd ?? '')?.[1] ?? '';
    expect(Buffer.from(token, 'base64').toString()).toBe('\0u1\0p"w\\d');
    await session.logout();
    expect(f.commands.at(-1)?.cmd).toBe('LOGOUT');
  });

  it('refuses a server without STARTTLS before any password is sent', async () => {
    const f = await fake({ greeting: CAPS_TLS });
    expect(await codeOf(openManageSieve(base(f.port)))).toBe('no_starttls');
    expect(f.commands).toEqual([]);
  });

  it('logs in over plain text only when the policy allows it', async () => {
    const f = await fake({ greeting: CAPS_TLS });
    const session = await openManageSieve(
      base(f.port, { policy: { allowPrivateHosts: true, allowInsecureTls: true } }),
    );
    expect(f.commands.find((c) => c.cmd.startsWith('AUTHENTICATE'))?.tls).toBe(false);
    session.close();
  });

  it('checks the certificate unless the policy and the account both allow skipping it', async () => {
    const f = await fake();
    expect(await codeOf(openManageSieve(base(f.port, { ca: undefined })))).toBe('tls_failed');
    expect(await codeOf(openManageSieve(base(f.port, { ca: undefined, skipTlsVerify: true })))).toBe(
      'tls_failed',
    );
    const s = await openManageSieve(
      base(f.port, {
        ca: undefined,
        skipTlsVerify: true,
        policy: { allowPrivateHosts: true, allowInsecureTls: true },
      }),
    );
    s.close();
    expect(f.commands.filter((c) => c.cmd.startsWith('AUTHENTICATE'))).toHaveLength(1);
  });

  it('checks the certificate against the account host, not the address it connects to', async () => {
    const f = await fake();
    expect(await codeOf(openManageSieve(base(f.port, { host: 'other.example' })))).toBe('tls_failed');
  });

  it('speaks implicit TLS', async () => {
    const f = await fake({ implicit: true });
    const s = await openManageSieve(base(f.port, { tls: 'implicit' }));
    expect(s.capabilities.implementation).toBe('Fake');
    s.close();
  });

  it('refuses a host that resolves to a private address unless the policy allows it', async () => {
    const f = await fake();
    expect(await codeOf(openManageSieve(base(f.port, { policy: {} })))).toBe('host_refused');
    expect(await codeOf(openManageSieve(base(f.port, { host: '127.0.0.1', policy: {} })))).toBe(
      'host_refused',
    );
    expect(f.commands).toEqual([]);
  });

  it('refuses bytes injected before the TLS handshake', async () => {
    const f = await fake({ afterStartTls: 'OK "injected"\r\n' });
    expect(await codeOf(openManageSieve(base(f.port)))).toBe('protocol');
    expect(f.commands.some((c) => c.cmd.startsWith('AUTHENTICATE'))).toBe(false);
  });

  it('reports a refused login', async () => {
    const f = await fake({
      handler: (cmd) =>
        cmd.startsWith('AUTHENTICATE') ? 'NO (AUTH-TOO-WEAK) "Authentication failed."\r\n' : undefined,
    });
    const err = await openManageSieve(base(f.port)).catch((e) => e);
    expect(err).toMatchObject({ code: 'auth_failed', serverCode: 'AUTH-TOO-WEAK' });
  });

  it('cancels a SASL continuation at once instead of waiting for the deadline', async () => {
    const f = await fake({
      handler: (cmd) => {
        if (cmd.startsWith('AUTHENTICATE')) return '""\r\n';
        if (cmd === '"*"') return 'NO "Authentication aborted"\r\n';
        return undefined;
      },
    });
    const t0 = Date.now();
    const err = await openManageSieve(base(f.port, { timeoutMs: 5000 })).catch((e) => e);
    expect(err).toMatchObject({ code: 'auth_failed' });
    expect(Date.now() - t0).toBeLessThan(2500);
    expect(f.commands.map((c) => c.cmd)).toContain('"*"');
  });

  it('works with a server older than RFC 5804: no VERSION, no CAPABILITY, no CHECKSCRIPT', async () => {
    const old = CAPS_TLS.replace('"VERSION" "1.0"\r\n', '');
    const f = await fake({
      implicit: true,
      greeting: old,
      handler: (cmd) => (cmd === 'CAPABILITY' ? 'NO "Unknown command"\r\n' : undefined),
    });
    const s = await openManageSieve(base(f.port, { tls: 'implicit' }));
    expect(s.capabilities).toMatchObject({ version: null, sieve: ['fileinto', 'vacation'] });
    expect(s.canCheckScript).toBe(false);
    await s.logout();
    // a server with VERSION that refuses CAPABILITY is still an error
    const g = await fake({
      implicit: true,
      handler: (cmd) => (cmd === 'CAPABILITY' ? 'NO "Unknown command"\r\n' : undefined),
    });
    expect(await codeOf(openManageSieve(base(g.port, { tls: 'implicit' })))).toBe('rejected');
  });

  it('reports no SASL PLAIN', async () => {
    const f = await fake({ greeting: CAPS_PLAIN.replace('"STARTTLS"\r\n', '') });
    expect(
      await codeOf(
        openManageSieve(base(f.port, { policy: { allowPrivateHosts: true, allowInsecureTls: true } })),
      ),
    ).toBe('no_plain');
  });

  it('times out on a silent server and an unreachable port', async () => {
    const f = await fake({ greeting: '' });
    const t0 = Date.now();
    expect(await codeOf(openManageSieve(base(f.port, { timeoutMs: 200 })))).toBe('timeout');
    expect(Date.now() - t0).toBeLessThan(1500);
    const closed = await fake();
    const port = closed.port;
    await new Promise((r) => closed.server.close(r));
    expect(await codeOf(openManageSieve(base(port)))).toBe('unreachable');
  });
});

describe('ManageSieveSession commands', () => {
  const scripts = new Map<string, string>([['plimail', 'keep;\r\n']]);
  let active = 'plimail';
  const handler: Handler = (cmd) => {
    const [verb] = cmd.split(' ');
    if (verb === 'LISTSCRIPTS') {
      return `${[...scripts.keys()].map((n) => `"${n}"${n === active ? ' ACTIVE' : ''}`).join('\r\n')}\r\nOK\r\n`;
    }
    if (verb === 'GETSCRIPT') {
      const name = /"(.*)"/.exec(cmd)?.[1] ?? '';
      const s = scripts.get(name);
      return s === undefined
        ? 'NO (NONEXISTENT) "Script does not exist."\r\n'
        : `{${Buffer.byteLength(s)}}\r\n${s}\r\nOK\r\n`;
    }
    if (verb === 'PUTSCRIPT') {
      const m = /^PUTSCRIPT "(.*?)" \{(\d+)\+\}\r\n([\s\S]*)$/.exec(cmd);
      if (!m || Buffer.byteLength(m[3] ?? '') !== Number(m[2])) return 'NO "bad literal"\r\n';
      scripts.set(m[1] ?? '', m[3] ?? '');
      return 'OK (WARNINGS) "line 1: careful"\r\n';
    }
    if (verb === 'CHECKSCRIPT') {
      const err = 'line 2: error: unknown command "frobnicate".\r\n';
      return cmd.includes('frobnicate') ? `NO {${err.length}}\r\n${err}\r\n` : 'OK\r\n';
    }
    if (verb === 'SETACTIVE') {
      active = /"(.*)"/.exec(cmd)?.[1] ?? '';
      return 'OK\r\n';
    }
    if (verb === 'DELETESCRIPT') return 'NO (ACTIVE) "You may not delete an active script"\r\n';
    if (verb === 'HAVESPACE') return cmd.endsWith(' 999999') ? 'NO (QUOTA/MAXSIZE) "Too big"\r\n' : 'OK\r\n';
    if (verb === 'NOOP') return 'BYE "Server shutting down"\r\n';
    return undefined;
  };

  it('lists, reads, checks, stores and activates scripts', async () => {
    const f = await fake({ handler });
    const result = await withManageSieve(base(f.port), async (s) => {
      expect(await s.listScripts()).toEqual([{ name: 'plimail', active: true }]);
      expect(await s.getScript('plimail')).toBe('keep;\r\n');
      const body = 'require "fileinto";\r\nif header :contains "subject" "été" { fileinto "Été"; }\r\n';
      expect(await s.checkScript(body)).toEqual({ warnings: null });
      expect(await s.putScript('vacances "2"', body)).toEqual({ warnings: 'line 1: careful' });
      await s.setActive(null);
      expect(f.commands.at(-1)?.cmd).toBe('SETACTIVE ""');
      return s.getScript('vacances "2"');
    });
    expect(result).toBe('require "fileinto";\r\nif header :contains "subject" "été" { fileinto "Été"; }\r\n');
    expect(f.commands.at(-1)?.cmd).toBe('LOGOUT');
  });

  it('turns NO answers into typed errors with the server text and code', async () => {
    const f = await fake({ handler });
    await withManageSieve(base(f.port), async (s) => {
      await expect(s.checkScript('frobnicate;')).rejects.toMatchObject({
        code: 'rejected',
        message: 'line 2: error: unknown command "frobnicate".\r\n',
      });
      await expect(s.getScript('nope')).rejects.toMatchObject({
        code: 'rejected',
        serverCode: 'NONEXISTENT',
      });
      await expect(s.deleteScript('plimail')).rejects.toMatchObject({ serverCode: 'ACTIVE' });
      expect(await s.haveSpace('x', 10)).toBe(true);
      expect(await s.haveSpace('x', 999999)).toBe(false);
      // the session still works after refusals
      expect(await s.listScripts()).toHaveLength(2);
    });
  });

  it('never sends a name that could smuggle a second command', async () => {
    const f = await fake({ handler });
    const s = await openManageSieve(base(f.port));
    const before = f.commands.length;
    await expect(s.getScript('x"\r\nDELETESCRIPT "plimail')).rejects.toMatchObject({
      code: 'invalid_argument',
    });
    await expect(s.putScript('ok', 'a\0b')).rejects.toMatchObject({ code: 'invalid_argument' });
    expect(f.commands.length).toBe(before);
    s.close();
  });

  it('closes on BYE and fails every later command', async () => {
    const f = await fake({ handler });
    const s = await openManageSieve(base(f.port));
    await expect(s.noop()).rejects.toMatchObject({ code: 'closed' });
    expect(s.usable).toBe(false);
    await expect(s.listScripts()).rejects.toMatchObject({ code: 'closed' });
  });

  it('runs concurrent commands one after the other', async () => {
    const f = await fake({ handler });
    const s = await openManageSieve(base(f.port));
    const [a, b2, c] = await Promise.all([s.getScript('plimail'), s.listScripts(), s.getScript('plimail')]);
    expect(a).toBe(c);
    expect(b2.length).toBeGreaterThan(0);
    s.close();
  });

  it('destroys a session whose command times out', async () => {
    const f = await fake({ handler: (cmd) => (cmd === 'LISTSCRIPTS' ? false : undefined) });
    const s = await openManageSieve(base(f.port, { timeoutMs: 300 }));
    await expect(s.listScripts()).rejects.toMatchObject({ code: 'timeout' });
    expect(s.usable).toBe(false);
  });
});

describe('a server that talks without end', () => {
  it('is left at the deadline of the session, however fast each answer comes', async () => {
    const f = await fake();
    const from = Date.now();
    const code = await codeOf(
      withManageSieve(base(f.port, { sessionMs: 400 }), async (s) => {
        for (;;) {
          await s.noop();
          await new Promise((r) => setTimeout(r, 10));
        }
      }),
    );
    expect(code).toBe('timeout');
    expect(Date.now() - from).toBeLessThan(3_000);
  });

  it('may send a large script, not a large list', async () => {
    const script = 'keep;\n'.repeat(100_000);
    const f = await fake({
      handler: (cmd) =>
        cmd.startsWith('GETSCRIPT')
          ? `{${script.length}}\r\n${script}\r\nOK\r\n`
          : cmd === 'LISTSCRIPTS'
            ? `${'"a script"\r\n'.repeat(100_000)}OK\r\n`
            : undefined,
    });
    const s = await openManageSieve(base(f.port));
    expect(await s.getScript('x')).toBe(script);
    expect(await codeOf(s.listScripts())).toBe('protocol');
  });
});
