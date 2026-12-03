import { describe, expect, it } from 'vitest';
import { createLogger, maskAddresses } from './logger.ts';

function capture() {
  const lines: string[] = [];
  const log = createLogger({ logLevel: 'trace' }, { write: (s) => void lines.push(s) });
  const last = () => JSON.parse(lines.at(-1) as string) as Record<string, unknown>;
  return { log, last };
}

describe('createLogger', () => {
  it('writes JSON lines honouring the level', () => {
    const lines: string[] = [];
    const log = createLogger({ logLevel: 'warn' }, { write: (s) => void lines.push(s) });
    log.info('hidden');
    log.error({ accountId: 'a1' }, 'boom');
    expect(lines).toHaveLength(1);
    const o = JSON.parse(lines[0] as string);
    expect(o).toMatchObject({ level: 'error', msg: 'boom', accountId: 'a1' });
  });

  it('redacts the encryption keys and the session secret, as a config object would carry them', () => {
    const { log, last } = capture();
    const config = {
      encryptionKey: 'a1'.repeat(32),
      encryptionKeyPrevious: 'b2'.repeat(32),
      sessionSecret: 's'.repeat(32),
      port: 3000,
    };
    log.error({ config, key: 'k'.repeat(64), secret: 'x' }, 'boot');
    const R = '[redacted]';
    expect(last()).toMatchObject({
      key: R,
      secret: R,
      config: { encryptionKey: R, encryptionKeyPrevious: R, sessionSecret: R, port: 3000 },
    });
  });

  it('redacts secrets and addresses at the top level and one level down', () => {
    const { log, last } = capture();
    log.warn(
      {
        password: 'hunter2',
        token: 't',
        authorization: 'Bearer x',
        cookie: 'sid=1',
        access_token: 'a',
        refresh_token: 'r',
        email: 'me@example.org',
        to: ['bob@example.org'],
        cc: 'c@example.org',
        bcc: 'd@example.org',
        creds: { pass: 'p', user: 'me' },
        smtp: { response: '550 <bob@example.org> unknown', rejected: ['bob@example.org'], code: 'EENVELOPE' },
        req: {
          headers: { authorization: 'Basic eA==', cookie: 'sid=2', 'set-cookie': 'sid=3', accept: '*/*' },
        },
      },
      'sending',
    );
    const o = last();
    const R = '[redacted]';
    expect(o).toMatchObject({
      password: R,
      token: R,
      authorization: R,
      cookie: R,
      access_token: R,
      refresh_token: R,
      email: R,
      to: R,
      cc: R,
      bcc: R,
      creds: { pass: R, user: 'me' },
      smtp: { response: R, rejected: R, code: 'EENVELOPE' },
      req: { headers: { authorization: R, cookie: R, 'set-cookie': R, accept: '*/*' } },
    });
    expect(JSON.stringify(o)).not.toMatch(/hunter2|example\.org|Bearer|sid=/);
  });

  it('keeps name, message, code and stack of an error, never what it carries', () => {
    const { log, last } = capture();
    const err = Object.assign(new Error('Invalid login: 535 Authentication failed'), {
      code: 'EAUTH',
      command: 'AUTH PLAIN AHVzZXIAaHVudGVyMg==',
      response: '535 Authentication failed',
      responseCode: 535,
      rejected: ['bob@example.org'],
    });
    log.error({ err, accountId: 'a1' }, 'smtp failed');
    const o = last();
    expect(o.err).toEqual({
      name: 'Error',
      message: 'Invalid login: 535 Authentication failed',
      code: 'EAUTH',
      responseCode: 535,
      stack: maskAddresses(err.stack as string),
    });
    expect(o.accountId).toBe('a1');
    // An error given as the first argument goes through the same serializer.
    log.error(err, 'smtp failed');
    expect(Object.keys(last().err as object).sort()).toEqual([
      'code',
      'message',
      'name',
      'responseCode',
      'stack',
    ]);
  });

  it('keeps the IMAP server reason, the cause and the errors of an AggregateError', () => {
    const { log, last } = capture();
    const imap = Object.assign(new Error('Command failed'), {
      responseText: "Mailbox doesn't exist: Archive",
      serverResponseCode: 'NONEXISTENT',
      executedCommand: '2 SELECT "Archive"',
    });
    log.warn({ err: new Error('sync failed', { cause: imap }) }, 'sync');
    expect(last().err).toMatchObject({
      message: 'sync failed',
      cause: {
        message: 'Command failed',
        responseText: "Mailbox doesn't exist: Archive",
        serverResponseCode: 'NONEXISTENT',
      },
    });
    expect(JSON.stringify(last())).not.toContain('SELECT');
    const refused = Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
    log.warn({ err: new AggregateError([refused], '') }, 'connect');
    expect(last().err).toMatchObject({ name: 'AggregateError', errors: [{ code: 'ECONNREFUSED' }] });
  });

  // The shapes the existing log calls use (packages/*, apps/*): every one of their fields survives.
  it.each([
    [{ err: 'OAuth token rejected', accountId: 'a1' }],
    [{ accountId: 'a1', folder: 'INBOX', uid: 42, messageRowId: 'm1', ruleId: 'r1' }],
    [{ accountId: 'a1', provider: 'google', err: 'invalid_grant' }],
    [{ method: 'POST', path: '/api/auth/login' }],
    [{ accountId: 'a1', reason: 'busy', waitMs: 2000, error: '421 try later' }],
    [{ accountId: 'a1', folder: 'INBOX', result: { exists: 3, uidNext: 9 } }],
    [{ userId: 'u1', passkeyId: 'p1', host: 'imap.example', port: 993, code: 'ETIMEDOUT' }],
    [{ recorded: 2, failed: 0, id: 'x', type: 'invite', count: 1, kind: 'pool', target: 'Trash' }],
    [{ instance: 'home', endpoint: 'ab12', device: 'cd34', platform: 'fcm', attempts: 3 }],
  ])('keeps %j', (fields) => {
    const { log, last } = capture();
    log.info(fields, 'm');
    expect(last()).toMatchObject(fields);
  });
});

describe('err address masking', () => {
  it('masks addresses in message, stack, responseText, name, code and nested errors, and keeps responseCode', () => {
    const { log, last } = capture();
    const err = Object.assign(new Error('550 5.1.1 <bob@example.org>: user unknown'), {
      name: 'SmtpError for carol@example.org',
      stack: 'Error: rcpt dave@mail.example.org refused\n    at send (x.js:1:1)',
      responseText: 'no mailbox eve@example.org',
      responseCode: 550,
      code: 'EENVELOPE',
      cause: new Error('relay denied for frank@example.org'),
      errors: [new Error('gone: gina@example.org')],
    });
    log.error({ err }, 'send failed');
    const o = last().err as Record<string, unknown>;
    expect(JSON.stringify(o)).not.toMatch(/@example/);
    expect(o).toMatchObject({ responseCode: 550, code: 'EENVELOPE' });
    expect(o.message).toBe('550 5.1.1 <[redacted]>: user unknown');
    expect((o.cause as { message: string }).message).toBe('relay denied for [redacted]');
    expect((o.errors as { message: string }[])[0]?.message).toBe('gone: [redacted]');
  });

  it('masks a string err and leaves text without an address alone', () => {
    const { log, last } = capture();
    log.warn({ err: 'bounce to hank@example.org' }, 'm');
    expect(last().err).toBe('bounce to [redacted]');
    expect(maskAddresses('user @ host, a@, @b, 12:30')).toBe('user @ host, a@, @b, 12:30');
  });

  it('leaves pnpm paths and versions in stacks readable, still masks addresses next to them', () => {
    const stack = [
      'Error: boom for ivy@example.org',
      '    at run (/app/node_modules/.pnpm/vitest@5.1.2_x/node_modules/vitest/dist/a.js:1:2)',
      '    at f (/app/node_modules/.pnpm/@scope+pkg@1.2.3/node_modules/@scope/pkg/i.js:3:4)',
      '    at g (node_modules/@scope/pkg/i.js) pkg@1.2.3-beta.foo',
    ].join('\n');
    expect(maskAddresses(stack)).toBe(stack.replace('ivy@example.org', '[redacted]'));
    expect(maskAddresses('x@host jo@a.b.example.co.uk, @scope/p')).toBe('x@host [redacted], @scope/p');
    expect(maskAddresses('at /app/x/jo@example.org/y')).toBe('at [redacted]/y');
  });

  it('stays linear on a pathological 100 KB input', () => {
    const inputs = [
      'a'.repeat(100_000),
      `${'a@'.repeat(50_000)}`,
      `${'a.'.repeat(50_000)}@`,
      `${'a'.repeat(100_000)}@`,
    ];
    const t = performance.now();
    for (const x of inputs) maskAddresses(x);
    expect(performance.now() - t).toBeLessThan(500);
  });
});
