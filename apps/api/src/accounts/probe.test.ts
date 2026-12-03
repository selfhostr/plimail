import { afterEach, describe, expect, it } from 'vitest';
import { createAccountProber, scrubbedError } from './probe.ts';

const POLICY = { allowPrivateHosts: false, allowInsecureTls: false, allowNonstandardPorts: false };
const IMAP = {
  host: 'imap.example.org',
  port: 993,
  secure: true,
  user: 'me',
  pass: 'hunter22',
  skipTlsVerify: true,
  email: 'me@example.org',
};
const SMTP = {
  host: 'smtp.example.org',
  port: 587,
  tls: 'STARTTLS',
  user: 'me',
  pass: 'hunter22',
  skipTlsVerify: false,
  email: 'me@example.org',
};

type Opts = object;

function fakeImap(connect: () => Promise<void>) {
  const made: Opts[] = [];
  const state = { loggedOut: false, closed: false };
  const factory = (o: Opts) => {
    made.push(o);
    return {
      connect,
      logout: async () => {
        state.loggedOut = true;
      },
      on: () => {},
      close: () => {
        state.closed = true;
      },
      usable: true,
    } as never;
  };
  return { made, state, factory };
}

afterEach(() => {
  delete process.env.SMTP_DISABLED;
});

describe('account prober, IMAP', () => {
  it('connects to the checked address, the name only as TLS servername, then logs out', async () => {
    const imap = fakeImap(async () => {});
    const prober = createAccountProber({
      lookup: async () => ['93.184.216.34'],
      createImapClient: imap.factory,
    });
    expect(await prober.imap(IMAP, POLICY, 1000)).toEqual({ ok: true });
    expect(imap.made[0]).toMatchObject({
      host: '93.184.216.34',
      port: 993,
      secure: true,
      servername: 'imap.example.org',
      auth: { user: 'me', pass: 'hunter22' },
      // skipTlsVerify is honoured only with the insecure TLS policy
      tls: { servername: 'imap.example.org', rejectUnauthorized: true },
    });
    expect(imap.state.loggedOut).toBe(true);
  });

  it('requires STARTTLS on a plain port unless insecure TLS is allowed', async () => {
    const imap = fakeImap(async () => {});
    const prober = createAccountProber({
      lookup: async () => ['93.184.216.34'],
      createImapClient: imap.factory,
    });
    await prober.imap({ ...IMAP, port: 143, secure: false }, POLICY, 1000);
    expect(imap.made[0]).toMatchObject({ doSTARTTLS: true });
  });

  it('refuses a name that resolves to a private address, without connecting', async () => {
    const imap = fakeImap(async () => {});
    const prober = createAccountProber({ lookup: async () => ['10.0.0.5'], createImapClient: imap.factory });
    expect(await prober.imap(IMAP, POLICY, 1000)).toEqual({
      ok: false,
      code: 'connection',
      error: 'IMAP: Host resolves to a private or reserved IP address',
    });
    expect(imap.made).toEqual([]);
    const allowed = await prober.imap(IMAP, { ...POLICY, allowPrivateHosts: true }, 1000);
    expect(allowed).toEqual({ ok: true });
  });

  it('refuses metadata and link-local addresses even with private hosts allowed', async () => {
    const imap = fakeImap(async () => {});
    for (const ip of ['169.254.169.254', '168.63.129.16', 'fd00:ec2::254']) {
      const prober = createAccountProber({ lookup: async () => [ip], createImapClient: imap.factory });
      expect(await prober.imap(IMAP, { ...POLICY, allowPrivateHosts: true }, 1000)).toMatchObject({
        ok: false,
        error: 'IMAP: Host is a loopback, link-local or reserved address',
      });
    }
    expect(imap.made).toEqual([]);
  });

  it('classifies a rejected login and keeps the password out of the text', async () => {
    const imap = fakeImap(async () => {
      throw Object.assign(new Error('Command failed'), {
        authenticationFailed: true,
        responseText: 'Authentication failed for hunter22',
      });
    });
    const prober = createAccountProber({
      lookup: async () => ['93.184.216.34'],
      createImapClient: imap.factory,
    });
    const r = await prober.imap(IMAP, POLICY, 1000);
    expect(r).toMatchObject({ ok: false, code: 'auth_failed' });
    expect(JSON.stringify(r)).not.toContain('hunter22');
  });

  it('gives up after the timeout and closes the socket', async () => {
    const imap = fakeImap(() => new Promise(() => {}));
    const prober = createAccountProber({
      lookup: async () => ['93.184.216.34'],
      createImapClient: imap.factory,
    });
    const r = await prober.imap(IMAP, POLICY, 20);
    expect(r).toEqual({ ok: false, code: 'connection', error: 'IMAP connection timed out after 0s' });
    expect(imap.state.closed).toBe(true);
  });
});

describe('account prober, SMTP', () => {
  function fakeSmtp(verify: () => Promise<true>) {
    const made: Opts[] = [];
    const state = { closed: 0 };
    const factory = (o: Opts) => {
      made.push(o);
      return {
        verify,
        close: () => {
          state.closed++;
        },
      };
    };
    return { made, state, factory };
  }

  it('verifies on the checked address with the account TLS rules', async () => {
    const smtp = fakeSmtp(async () => true);
    const prober = createAccountProber({
      lookup: async () => ['93.184.216.35'],
      createSmtpTransport: smtp.factory as never,
      env: {},
    });
    expect(await prober.smtp(SMTP, POLICY, 1000)).toEqual({ ok: true });
    expect(smtp.made[0]).toMatchObject({
      host: '93.184.216.35',
      port: 587,
      secure: false,
      requireTLS: true,
      auth: { user: 'me', pass: 'hunter22' },
      tls: { servername: 'smtp.example.org', rejectUnauthorized: true },
    });
    expect(smtp.state.closed).toBeGreaterThan(0);
  });

  it('classifies EAUTH as a rejected password, scrubbed', async () => {
    const smtp = fakeSmtp(async () => {
      throw Object.assign(new Error('Invalid login: 535 bad hunter22'), { code: 'EAUTH', responseCode: 535 });
    });
    const prober = createAccountProber({
      lookup: async () => ['93.184.216.35'],
      createSmtpTransport: smtp.factory as never,
      env: {},
    });
    const r = await prober.smtp(SMTP, POLICY, 1000);
    expect(r).toEqual({ ok: false, code: 'auth_failed', error: 'SMTP: Invalid login: 535 bad ***' });
  });

  it('contacts nothing while sending is off', async () => {
    process.env.SMTP_DISABLED = '1';
    let looked = false;
    const smtp = fakeSmtp(async () => true);
    const prober = createAccountProber({
      lookup: async () => {
        looked = true;
        return ['93.184.216.35'];
      },
      createSmtpTransport: smtp.factory as never,
    });
    const r = await prober.smtp(SMTP, POLICY, 1000);
    expect(r).toMatchObject({ ok: false, code: 'connection' });
    expect(looked).toBe(false);
    expect(smtp.made).toEqual([]);
  });

  it('refuses plain-text SMTP without the insecure TLS policy', async () => {
    const smtp = fakeSmtp(async () => true);
    const prober = createAccountProber({
      lookup: async () => ['93.184.216.35'],
      createSmtpTransport: smtp.factory as never,
    });
    const r = await prober.smtp({ ...SMTP, tls: 'none' }, POLICY, 1000);
    expect(r).toMatchObject({ ok: false, code: 'connection' });
    expect(smtp.made).toEqual([]);
  });
});

describe('scrubbedError', () => {
  it('masks every secret and caps the length', () => {
    expect(scrubbedError('a pw b pw', ['pw'])).toBe('a pw b pw');
    expect(scrubbedError('a pwd b pwd', ['pwd'])).toBe('a *** b ***');
    expect(scrubbedError('x'.repeat(400), []).length).toBe(303);
  });
});
