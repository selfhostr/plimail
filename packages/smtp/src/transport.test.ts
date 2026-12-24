import type SMTPTransport from 'nodemailer/lib/smtp-transport/index.js';
import { describe, expect, it } from 'vitest';
import { SendError } from './errors.ts';
import {
  accountTransportOptions,
  createStageTracker,
  ehloName,
  isBusyRefusal,
  SESSION_BASE_MS,
  SHORT_ANSWER_TIMEOUT_MS,
  type SmtpAccount,
  type StagedError,
  sendWithRetry,
} from './transport.ts';

type Log = Array<['client' | 'server', string]>;

function track(log: Log) {
  const t = createStageTracker();
  const logger = t.logger as unknown as { debug(entry: object, msg: string): void };
  for (const [tnx, line] of log) logger.debug({ tnx }, line);
  return t.stage;
}

describe('stage tracker', () => {
  it('sees nothing before MAIL FROM', () => {
    expect(
      track([
        ['server', '220 hi'],
        ['client', 'EHLO x'],
        ['server', '250 ok'],
      ]),
    ).toEqual({
      mailFromSent: false,
      bodyStarted: false,
    });
  });
  it('marks the body started on a 354 to DATA, in order, also pipelined', () => {
    const pipelined: Log = [
      ['client', 'MAIL FROM:<a@x>'],
      ['client', 'RCPT TO:<b@x>'],
      ['client', 'DATA'],
      ['server', '250 ok'],
      ['server', '250 ok'],
    ];
    expect(track(pipelined)).toEqual({ mailFromSent: true, bodyStarted: false });
    expect(track([...pipelined, ['server', '354 go']])).toEqual({ mailFromSent: true, bodyStarted: true });
  });
  it('does not count a refused DATA as a started body', () => {
    const log: Log = [
      ['client', 'MAIL FROM:<a@x>'],
      ['server', '250 ok'],
      ['client', 'RCPT TO:<b@x>'],
      ['server', '250 ok'],
      ['client', 'DATA'],
      ['server', '554 no'],
    ];
    expect(track(log).bodyStarted).toBe(false);
  });
  it('counts the body as started once DATA is written when the pairing is lost', () => {
    const log: Log = [
      ['client', 'MAIL FROM:<a@x>'],
      ['client', 'RSET'],
      ['client', 'DATA'],
    ];
    expect(track(log).bodyStarted).toBe(true);
  });
});

describe('isBusyRefusal', () => {
  const e = (fields: object) => Object.assign(new Error('x'), fields) as StagedError;
  it('takes 421 at any command and any 4xx at greeting or EHLO', () => {
    expect(isBusyRefusal(e({ responseCode: 421, command: 'AUTH PLAIN' }))).toBe(true);
    expect(isBusyRefusal(e({ responseCode: 450, command: 'CONN' }))).toBe(true);
    expect(isBusyRefusal(e({ responseCode: 451, command: 'EHLO' }))).toBe(true);
    expect(isBusyRefusal(e({ responseCode: 451, command: 'RCPT TO' }))).toBe(false);
    expect(isBusyRefusal(e({ responseCode: 550, command: 'CONN' }))).toBe(false);
    expect(
      isBusyRefusal(Object.assign(new Error('Invalid greeting. response=421 busy'), {}) as StagedError),
    ).toBe(true);
  });
});

type Script = Array<{ log?: Log; error?: Partial<StagedError> & { message: string } }>;

function fakeTransport(script: Script) {
  const hosts: string[] = [];
  const createTransport = (options: SMTPTransport.Options) => {
    hosts.push(String(options.host));
    const step = script.shift();
    if (!step) throw new Error('unexpected attempt');
    const logger = options.logger as unknown as { debug(entry: object, msg: string): void };
    return {
      async sendMail() {
        for (const [tnx, line] of step.log ?? []) logger.debug({ tnx }, line);
        if (step.error) throw Object.assign(new Error(step.error.message), step.error);
        return {
          messageId: '<m@x>',
          accepted: ['b@x'],
          rejected: [],
        } as unknown as SMTPTransport.SentMessageInfo;
      },
      close() {},
    };
  };
  return { createTransport, hosts };
}

function clock() {
  let t = 0;
  const waits: number[] = [];
  return {
    now: () => t,
    sleep: async (ms: number) => {
      waits.push(ms);
      t += ms;
    },
    waits,
  };
}

const busy = { message: 'Invalid greeting. response=421 too busy', responseCode: 421, command: 'CONN' };

describe('sendWithRetry', () => {
  it('retries a 421 before MAIL FROM after 3 s then 8 s plus jitter, then succeeds', async () => {
    const { createTransport, hosts } = fakeTransport([{ error: busy }, { error: busy }, {}]);
    const c = clock();
    const info = await sendWithRetry(
      {},
      { addresses: ['10.0.0.1'], host: 'smtp', options: {}, createTransport, ...c, random: () => 0.5 },
    );
    expect(info.messageId).toBe('<m@x>');
    expect(c.waits).toEqual([3500, 8500]);
    expect(hosts).toEqual(['10.0.0.1', '10.0.0.1', '10.0.0.1']);
  });

  it('gives up after the two retries', async () => {
    const { createTransport } = fakeTransport([{ error: busy }, { error: busy }, { error: busy }]);
    const c = clock();
    await expect(
      sendWithRetry({}, { addresses: [], host: 'smtp', options: {}, createTransport, ...c, random: () => 0 }),
    ).rejects.toMatchObject({ responseCode: 421, smtpStage: { mailFromSent: false } });
    expect(c.waits).toEqual([3000, 8000]);
  });

  it('never retries once MAIL FROM went out, even on a 421', async () => {
    const { createTransport } = fakeTransport([
      {
        log: [['client', 'MAIL FROM:<a@x>']],
        error: { message: 'busy', responseCode: 421, command: 'MAIL FROM' },
      },
      {},
    ]);
    const c = clock();
    await expect(
      sendWithRetry({}, { addresses: [], host: 'h', options: {}, createTransport, ...c }),
    ).rejects.toMatchObject({
      smtpStage: { mailFromSent: true, bodyStarted: false },
    });
    expect(c.waits).toEqual([]);
  });

  it('does not retry a wait that would not fit the 45 s budget', async () => {
    const { createTransport } = fakeTransport([{ error: busy }, { error: busy }]);
    const c = clock();
    // The first attempt took 33 s: 33 + 3 + 10 (one more attempt) is over 45.
    let calls = 0;
    const now = () => c.now() + (calls++ > 0 ? 33_000 : 0);
    await expect(
      sendWithRetry(
        {},
        { addresses: [], host: 'h', options: {}, createTransport, now, sleep: c.sleep, random: () => 0 },
      ),
    ).rejects.toThrow();
    expect(c.waits).toEqual([]);
  });

  it('fails over to the next address only after a connection error before MAIL FROM', async () => {
    const conn = { message: 'connect ECONNREFUSED', code: 'ESOCKET', command: 'CONN' };
    const ok = fakeTransport([{ error: conn }, {}]);
    await sendWithRetry(
      {},
      { addresses: ['a', 'b'], host: 'h', options: {}, createTransport: ok.createTransport, ...clock() },
    );
    expect(ok.hosts).toEqual(['a', 'b']);

    const late = fakeTransport([{ log: [['client', 'MAIL FROM:<a@x>']], error: conn }, {}]);
    await expect(
      sendWithRetry(
        {},
        { addresses: ['a', 'b'], host: 'h', options: {}, createTransport: late.createTransport, ...clock() },
      ),
    ).rejects.toThrow('ECONNREFUSED');
    expect(late.hosts).toEqual(['a']);
  });

  it('passes a bounded attempt timeout', async () => {
    const seen: SMTPTransport.Options[] = [];
    const createTransport = (o: SMTPTransport.Options) => {
      seen.push(o);
      return { sendMail: async () => ({}) as SMTPTransport.SentMessageInfo, close() {} };
    };
    await sendWithRetry({}, { addresses: [], host: 'h', options: { port: 25 }, createTransport, ...clock() });
    expect(seen[0]).toMatchObject({
      host: 'h',
      port: 25,
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      // never before the limits of the session itself
      socketTimeout: expect.toSatisfy((ms: number) => ms > SESSION_BASE_MS + SHORT_ANSWER_TIMEOUT_MS),
      transactionLog: true,
    });
  });
});

describe('ehloName', () => {
  it('prefers SMTP_EHLO_NAME, then a dotted APP_URL host, never an IPv4 literal', () => {
    expect(ehloName({ SMTP_EHLO_NAME: ' mx.example.test ', APP_URL: 'https://a.example.test' })).toBe(
      'mx.example.test',
    );
    expect(ehloName({ APP_URL: 'https://mail.example.test:8443/x' })).toBe('mail.example.test');
    expect(ehloName({ APP_URL: 'http://192.168.0.1' })).toBeUndefined();
    expect(ehloName({ APP_URL: 'http://localhost' })).toBeUndefined();
    expect(ehloName({})).toBeUndefined();
  });
});

describe('accountTransportOptions', () => {
  const account: SmtpAccount = {
    email_address: 'ann@example.test',
    auth_user: 'imap-user',
    auth_pass: 'enc-imap',
    smtp_auth_user: null,
    smtp_auth_pass: 'enc-smtp',
    smtp_host: 'smtp.example.test',
    smtp_port: 587,
    smtp_tls: 'STARTTLS',
    imap_skip_tls_verify: true,
    oauth_provider: null,
    oauth_access_token: null,
  };
  const dec = (v: string | null) => (v?.startsWith('enc-') ? v.slice(4) : null);
  const strict = { allowInsecureTls: false };

  it('falls back on the IMAP login for each credential on its own and requires TLS', () => {
    const o = accountTransportOptions(account, strict, dec);
    expect(o.auth).toEqual({ user: 'imap-user', pass: 'smtp' });
    expect(o).toMatchObject({ secure: false, requireTLS: true, tls: { rejectUnauthorized: true } });
  });
  it('uses implicit TLS for SSL or port 465', () => {
    expect(
      accountTransportOptions({ ...account, smtp_tls: 'SSL', smtp_port: 2465 }, strict, dec).secure,
    ).toBe(true);
  });
  it('refuses plain-text SMTP unless the policy allows insecure TLS', () => {
    expect(() => accountTransportOptions({ ...account, smtp_tls: 'none' }, strict, dec)).toThrow(SendError);
    const o = accountTransportOptions({ ...account, smtp_tls: 'none' }, { allowInsecureTls: true }, dec);
    expect(o).toMatchObject({ ignoreTLS: true, requireTLS: false, tls: { rejectUnauthorized: false } });
  });
  it('keeps STARTTLS required for an account set to it when the admin allows insecure TLS', () => {
    const lax = { allowInsecureTls: true };
    const mine = { ...account, imap_skip_tls_verify: false };
    const at = (a: SmtpAccount, addresses?: string[]) =>
      accountTransportOptions(a, { ...lax, ...(addresses ? { addresses } : {}) }, dec).requireTLS;
    expect(at(mine)).toBe(true);
    expect(at(mine, ['93.184.216.34'])).toBe(true);
    expect(at(mine, ['192.168.1.5', '93.184.216.34'])).toBe(true);
    // a server of the instance's network, or the account's own choice
    expect(at(mine, ['192.168.1.5'])).toBe(false);
    expect(at(account, ['93.184.216.34'])).toBe(false);
  });
  it('sends the token of a provider sign-in only over checked TLS', () => {
    for (const smtp_tls of ['STARTTLS', 'none']) {
      const o = accountTransportOptions(
        { ...account, smtp_tls, oauth_provider: 'google', oauth_access_token: 'enc-tok' },
        { allowInsecureTls: true, addresses: ['192.168.1.5'] },
        dec,
      );
      expect(o).toMatchObject({ requireTLS: true, tls: { rejectUnauthorized: true } });
      expect(o.ignoreTLS).toBeUndefined();
    }
  });
  it('answers 502 for a credential that does not decrypt', () => {
    try {
      accountTransportOptions({ ...account, smtp_auth_pass: 'garbage', auth_pass: null }, strict, dec);
      expect.unreachable();
    } catch (err) {
      expect(err).toMatchObject({ status: 502 });
    }
  });
  it('uses XOAUTH2 for OAuth accounts', () => {
    const o = accountTransportOptions(
      { ...account, oauth_provider: 'google', oauth_access_token: 'enc-tok' },
      strict,
      dec,
    );
    expect(o.auth).toEqual({ type: 'OAuth2', user: 'imap-user', accessToken: 'tok' });
  });
});
