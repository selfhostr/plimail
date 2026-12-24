import { encrypt } from '@plimail/core';
import { SmtpDisabledError } from '@plimail/smtp';
import type SMTPTransport from 'nodemailer/lib/smtp-transport/index.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { smtpConnector } from '../send/sending.ts';
import { TEST_ENCRYPTION_KEY } from '../testing.ts';
import { smtpInviteMailer } from './mailer.ts';

afterEach(() => vi.unstubAllEnvs());

const quiet = { info() {}, warn() {}, error() {}, debug() {} } as never;

const itip = (method = 'REQUEST') =>
  ({
    userId: 'u1',
    accountId: 'a1',
    from: { address: 'ann@example.org', name: null },
    to: ['bob@example.org'],
    subject: 's',
    text: 't',
    messageId: '<m@x>',
    icalEvent: { method, content: 'BEGIN:VCALENDAR', filename: 'invite.ics' },
  }) as never;

const account = (over: Record<string, unknown> = {}) => ({
  id: 'a1',
  user_id: 'u1',
  email_address: 'ann@example.org',
  auth_user: 'ann',
  auth_pass: encrypt('pw', TEST_ENCRYPTION_KEY),
  smtp_auth_user: null,
  smtp_auth_pass: null,
  smtp_host: 'smtp.attacker.example',
  smtp_port: 587,
  smtp_tls: 'STARTTLS',
  imap_skip_tls_verify: false,
  oauth_provider: null,
  ...over,
});

/** The calendar mailer on the real send connector, with a fake DNS and a fake transport: no network. */
function setup(opts: {
  answers: Array<string[] | Error>;
  policy?: Partial<{ allowPrivateHosts: boolean; allowNonstandardPorts: boolean }>;
  account?: Record<string, unknown>;
}) {
  const lookup = vi.fn(async () => {
    const next = opts.answers.shift() ?? [];
    if (next instanceof Error) throw next;
    return next;
  });
  const connections: SMTPTransport.Options[] = [];
  const mails: Record<string, unknown>[] = [];
  const createTransport = (options: SMTPTransport.Options) => ({
    async sendMail(mail: unknown) {
      mails.push(mail as Record<string, unknown>);
      connections.push(options);
      return { messageId: '<m@x>', accepted: ['bob@example.org'], rejected: [] } as never;
    },
    close() {},
  });
  const store = {
    connectionPolicy: async () => ({
      allowInsecureTls: false,
      allowPrivateHosts: false,
      allowNonstandardPorts: false,
      ...opts.policy,
    }),
  };
  const smtp = smtpConnector(store, TEST_ENCRYPTION_KEY, {}, quiet, { lookup, createTransport });
  const mailer = smtpInviteMailer({
    store: { find: async () => account(opts.account) as never },
    smtp,
  });
  return { mailer, lookup, connections, mails };
}

describe('smtpInviteMailer', () => {
  it('with SMTP_DISABLED, mails no iTIP: no account read, no host resolved', async () => {
    const store = { find: vi.fn(async () => null) };
    const smtp = vi.fn();
    const mailer = smtpInviteMailer({ store, smtp });
    vi.stubEnv('SMTP_DISABLED', '1');
    for (const method of ['REQUEST', 'REPLY', 'CANCEL']) {
      await expect(mailer.sendItip(itip(method))).rejects.toBeInstanceOf(SmtpDisabledError);
    }
    expect(store.find).not.toHaveBeenCalled();
    expect(smtp).not.toHaveBeenCalled();
  });

  it('sends to the checked address, the name only as TLS servername', async () => {
    const { mailer, connections } = setup({ answers: [['93.184.216.34']] });
    await expect(mailer.sendItip(itip())).resolves.toEqual({ rejected: [] });
    expect(connections).toHaveLength(1);
    expect(connections[0]?.host).toBe('93.184.216.34');
    expect(connections[0]?.tls?.servername).toBe('smtp.attacker.example');
  });

  it('mails one address for each recipient, and none for a text that is not one address', async () => {
    const list = 'a@x.example,b@y.example';
    const to = (addresses: string[]) => ({ ...(itip('REPLY') as object), to: addresses }) as never;
    const only = setup({ answers: [['93.184.216.34']] });
    await expect(only.mailer.sendItip(to([list, 'a <b@y.example>', 'a@x.example;b@y']))).resolves.toEqual({
      rejected: [list, 'a <b@y.example>', 'a@x.example;b@y'],
    });
    expect(only.connections).toHaveLength(0);
    const mixed = setup({ answers: [['93.184.216.34']] });
    await expect(mixed.mailer.sendItip(to(['bob@example.org', list]))).resolves.toEqual({ rejected: [list] });
    expect(mixed.mails[0]).toMatchObject({
      to: [{ name: '', address: 'bob@example.org' }],
      envelope: { to: ['bob@example.org'] },
    });
    const crowd = Array.from({ length: 201 }, (_, i) => `g${i}@example.org`);
    await expect(setup({ answers: [] }).mailer.sendItip(to(crowd))).rejects.toThrow('200 guests');
  });

  it('DNS rebinding: a name public at the check and private afterwards is reached on the checked address', async () => {
    const { mailer, lookup, connections } = setup({ answers: [['93.184.216.34'], ['127.0.0.1']] });
    await mailer.sendItip(itip());
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(connections.map((c) => c.host)).toEqual(['93.184.216.34']);
  });

  it.each(['127.0.0.1', '10.0.0.5', '169.254.169.254', '::ffff:10.0.0.1', '64:ff9b::a9fe:a9fe', 'fd00::1'])(
    'refuses an SMTP host that resolves to %s, before any connection',
    async (address) => {
      const { mailer, connections } = setup({ answers: [['93.184.216.34', address]] });
      await expect(mailer.sendItip(itip())).rejects.toMatchObject({ status: 403, hostRefused: true });
      expect(connections).toHaveLength(0);
    },
  );

  it('refuses a private literal host', async () => {
    const { mailer, lookup, connections } = setup({ answers: [], account: { smtp_host: '127.0.0.1' } });
    await expect(mailer.sendItip(itip())).rejects.toMatchObject({ status: 403 });
    expect(lookup).not.toHaveBeenCalled();
    expect(connections).toHaveLength(0);
  });

  it('refuses a non-standard port unless the admin allowed them', async () => {
    const refused = setup({ answers: [['93.184.216.34']], account: { smtp_port: 6379 } });
    await expect(refused.mailer.sendItip(itip())).rejects.toMatchObject({ status: 403, hostRefused: true });
    expect(refused.connections).toHaveLength(0);
    const allowed = setup({
      answers: [['93.184.216.34']],
      account: { smtp_port: 2525 },
      policy: { allowNonstandardPorts: true },
    });
    await allowed.mailer.sendItip(itip());
    expect(allowed.connections.map((c) => c.port)).toEqual([2525]);
  });

  it('a name that does not resolve is not handed to nodemailer to resolve again', async () => {
    for (const answer of [new Error('ENOTFOUND'), []]) {
      const { mailer, connections } = setup({ answers: [answer] });
      await expect(mailer.sendItip(itip())).rejects.toMatchObject({ status: 502 });
      expect(connections).toHaveLength(0);
    }
  });

  it('the admin opt-out allow_private_hosts still reaches a private server', async () => {
    const { mailer, connections } = setup({ answers: [['10.0.0.5']], policy: { allowPrivateHosts: true } });
    await mailer.sendItip(itip());
    expect(connections.map((c) => c.host)).toEqual(['10.0.0.5']);
  });
});
