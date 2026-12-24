import { createServer } from 'node:net';
import { createLogger, encrypt } from '@plimail/core';
import { createSmtpTransport } from '@plimail/smtp';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTestDb } from '../testing/db.ts';
import { emptyDb } from '../testing.ts';
import {
  refusedPlainText,
  SettingsMailer,
  SMTP_DISABLED_MESSAGE,
  SystemEmailNotConfigured,
  warnPlainTextRelay,
} from './mailer.ts';

const log = createLogger({ logLevel: 'silent' });
const KEY = '00'.repeat(32);

describe('SettingsMailer', () => {
  it('has nothing to send with when neither the system email nor a fallback account exists', async () => {
    const mailer = new SettingsMailer(emptyDb(), KEY, log, {
      createTransport: () => {
        throw new Error('no transport expected');
      },
    });
    const mail = { to: 'a@example.com', subject: 's', text: 't' };
    await expect(mailer.send(mail)).rejects.toBeInstanceOf(SystemEmailNotConfigured);
    await expect(mailer.send(mail, { fallbackUserId: 'u1' })).rejects.toBeInstanceOf(
      SystemEmailNotConfigured,
    );
    await expect(mailer.verify()).rejects.toBeInstanceOf(SystemEmailNotConfigured);
  });

  it('contacts no server with SMTP_DISABLED', async () => {
    const mailer = new SettingsMailer(emptyDb(), KEY, log, { disabled: true });
    await expect(mailer.send({ to: 'a@example.com', subject: 's', text: 't' })).rejects.toThrow(
      SMTP_DISABLED_MESSAGE,
    );
    await expect(mailer.verify()).rejects.toThrow(SMTP_DISABLED_MESSAGE);
  });
});

describe('SettingsMailer and the SMTP_DISABLED environment variable', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('refuses at each use, without the option, before reading the settings or making a transport', async () => {
    let made = 0;
    const db = new Proxy(emptyDb(), {
      get() {
        throw new Error('the settings must not be read');
      },
    });
    const mailer = new SettingsMailer(db, KEY, log, {
      createTransport: () => {
        made++;
        throw new Error('no transport expected');
      },
    });
    vi.stubEnv('SMTP_DISABLED', '1');
    await expect(
      mailer.send({ to: 'a@example.com', subject: 's', text: 't' }, { fallbackUserId: 'u1' }),
    ).rejects.toThrow(SMTP_DISABLED_MESSAGE);
    await expect(mailer.verify()).rejects.toThrow(SMTP_DISABLED_MESSAGE);
    expect(made).toBe(0);
  });
});

describe('SettingsMailer: the system SMTP connects to the address it checked', () => {
  async function setup(opts: {
    answers: string[][];
    config?: Record<string, unknown>;
    allowPrivate?: boolean;
  }) {
    const t = await createTestDb();
    await t.db
      .insertInto('system_settings')
      .values([
        {
          key: 'system_email_config',
          value: JSON.stringify({
            host: 'smtp.rebind.example',
            user: 'sys',
            pass: encrypt('pw', KEY),
            ...opts.config,
          }),
        },
        ...(opts.allowPrivate ? [{ key: 'allow_private_hosts', value: 'true' }] : []),
      ])
      .onConflict((oc) => oc.column('key').doUpdateSet((eb) => ({ value: eb.ref('excluded.value') })))
      .execute();
    const resolve = vi.fn(async () => opts.answers.shift() ?? []);
    const connections: Array<{ host?: string; servername?: string }> = [];
    const mailer = new SettingsMailer(t.db, KEY, log, {
      resolve,
      createTransport: (options) => {
        connections.push({ host: options.host, servername: options.tls?.servername });
        return { sendMail: async () => {}, verify: async () => {}, close: () => {} };
      },
    });
    return { t, mailer, resolve, connections };
  }
  const mail = { to: 'a@example.com', subject: 's', text: 't' };

  it('DNS rebinding: public at the check, private afterwards, the connection goes to the checked address', async () => {
    const { t, mailer, resolve, connections } = await setup({ answers: [['93.184.216.34'], ['127.0.0.1']] });
    try {
      await mailer.send(mail);
      expect(resolve).toHaveBeenCalledTimes(1);
      expect(connections).toEqual([{ host: '93.184.216.34', servername: 'smtp.rebind.example' }]);
    } finally {
      await t.close();
    }
  });

  it('refuses a name that resolves to a private address, before any connection', async () => {
    const { t, mailer, connections } = await setup({ answers: [['93.184.216.34', '169.254.169.254']] });
    try {
      await expect(mailer.verify()).rejects.toThrow('private or reserved');
      expect(connections).toEqual([]);
    } finally {
      await t.close();
    }
  });

  it('a name that does not resolve is not handed to nodemailer to resolve again', async () => {
    const { t, mailer, connections } = await setup({ answers: [[]] });
    try {
      await expect(mailer.verify()).rejects.toThrow('did not resolve');
      expect(connections).toEqual([]);
    } finally {
      await t.close();
    }
  });

  it('a public literal is used as is, without a servername', async () => {
    const { t, mailer, resolve, connections } = await setup({
      answers: [],
      config: { host: '93.184.216.34' },
    });
    try {
      await mailer.verify();
      expect(resolve).not.toHaveBeenCalled();
      expect(connections).toEqual([{ host: '93.184.216.34', servername: undefined }]);
    } finally {
      await t.close();
    }
  });

  it('allow_private_hosts keeps the name: the admin opt-out works as before', async () => {
    const { t, mailer, resolve, connections } = await setup({
      answers: [['10.0.0.5']],
      config: { host: 'mail.lan' },
      allowPrivate: true,
    });
    try {
      await mailer.verify();
      expect(resolve).not.toHaveBeenCalled();
      expect(connections).toEqual([{ host: 'mail.lan', servername: undefined }]);
    } finally {
      await t.close();
    }
  });
});

describe('SettingsMailer fallback accounts (forgot-password)', () => {
  async function setup() {
    const t = await createTestDb();
    const user = async (username: string, isAdmin: boolean) =>
      (
        await t.db
          .insertInto('users')
          .values({ username, password_hash: 'x', is_admin: isAdmin })
          .returning('id')
          .executeTakeFirstOrThrow()
      ).id;
    const account = (userId: string, email: string) =>
      t.db
        .insertInto('email_accounts')
        .values({
          user_id: userId,
          name: email,
          email_address: email,
          imap_host: 'imap.example.org',
          smtp_host: 'smtp.example.org',
          auth_user: email,
          auth_pass: encrypt('secret', KEY),
        })
        .execute();
    const froms: string[] = [];
    const mailer = new SettingsMailer(t.db, KEY, log, {
      resolve: async () => ['93.184.216.34'],
      createTransport: () =>
        ({
          sendMail: async (m: { from: string }) => {
            froms.push(m.from);
          },
          close: () => {},
        }) as never,
    });
    return { t, user, account, froms, mailer };
  }
  const mail = { to: 'a@example.com', subject: 's', text: 't' };

  it("never sends from a personal account unless an invite asks for the sender's own", async () => {
    const { t, user, account, froms, mailer } = await setup();
    try {
      const alice = await user('alice', false);
      const admin = await user('admin', true);
      await account(admin, 'admin@example.org');
      await account(alice, 'alice@example.org');
      // Reset link and sign-in code: no option, system email only.
      await expect(mailer.send(mail)).rejects.toBeInstanceOf(SystemEmailNotConfigured);
      // Another user's account is never borrowed, admin or not.
      const bob = await user('bob', false);
      await expect(mailer.send(mail, { fallbackUserId: bob })).rejects.toBeInstanceOf(
        SystemEmailNotConfigured,
      );
      expect(froms).toEqual([]);
      // Invites: the admin's own account.
      await mailer.send(mail, { fallbackUserId: admin });
      expect(froms).toEqual(['admin@example.org <admin@example.org>']);
    } finally {
      await t.close();
    }
  });

  it('does not fall back to a personal account when the system email is set but fails', async () => {
    const { t, user, account, froms, mailer } = await setup();
    try {
      const admin = await user('admin', true);
      await account(admin, 'admin@example.org');
      await t.db
        .insertInto('system_settings')
        .values({
          key: 'system_email_config',
          value: JSON.stringify({ host: 'smtp.system.example', user: 'sys', pass: encrypt('pw', KEY) }),
        })
        .execute();
      // The system transport is built by the same stub, so make it fail for this host only.
      const failing = new SettingsMailer(t.db, KEY, log, {
        resolve: async (host) => (host === 'smtp.system.example' ? ['10.0.0.1'] : ['93.184.216.34']),
        createTransport: () => {
          froms.push('personal transport made');
          return { sendMail: async () => {}, close: () => {} } as never;
        },
      });
      await expect(failing.send(mail)).rejects.toThrow('private or reserved');
      expect(froms).toEqual([]);
    } finally {
      await t.close();
    }
  });
});

describe('SettingsMailer: a server that does not offer STARTTLS', () => {
  /** What such a server on loopback hears when the system email signs in there. */
  async function heard(settings: Record<string, string> = {}, address = '93.184.216.34') {
    const lines: string[] = [];
    const server = createServer((socket) => {
      socket.on('error', () => {});
      socket.write('220 plain ESMTP\r\n');
      socket.on('data', (d) => {
        const line = d.toString();
        lines.push(line);
        if (/^EHLO/i.test(line)) socket.write('250-plain\r\n250 AUTH PLAIN\r\n');
        else if (/^AUTH PLAIN/i.test(line)) socket.write('235 ok\r\n');
        else if (/^QUIT/i.test(line)) socket.end('221 bye\r\n');
        else socket.write('502 not here\r\n');
      });
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const { port } = server.address() as { port: number };
    const t = await createTestDb();
    const config = { host: 'smtp.example.com', port, user: 'sys', pass: encrypt('pw', KEY) };
    await t.db
      .insertInto('system_settings')
      .values(
        Object.entries({ system_email_config: JSON.stringify(config), ...settings }).map(([key, value]) => ({
          key,
          value,
        })),
      )
      .onConflict((oc) => oc.column('key').doUpdateSet((eb) => ({ value: eb.ref('excluded.value') })))
      .execute();
    const mailer = new SettingsMailer(t.db, KEY, log, {
      resolve: async () => [address],
      createTransport: (o) => createSmtpTransport({ ...o, host: '127.0.0.1' }),
    });
    const error = await mailer.verify().then(
      () => null,
      (err: Error) => err.message,
    );
    server.close();
    await t.close();
    return { error, signedIn: lines.some((l) => /^AUTH/i.test(l)) };
  }

  it('never gets the password in clear', async () => {
    const { error, signedIn } = await heard();
    expect(refusedPlainText(new Error(String(error)))).toBe(true);
    expect(signedIn).toBe(false);
  });

  it('is used as it is on the local network once the administrator allowed insecure TLS, never elsewhere', async () => {
    const lax = { allow_insecure_tls: 'true', allow_private_hosts: 'true' };
    expect(await heard(lax, '192.168.1.5')).toEqual({ error: null, signedIn: true });
    expect((await heard({ ...lax, allow_insecure_tls: 'false' }, '192.168.1.5')).signedIn).toBe(false);
    expect((await heard(lax)).signedIn).toBe(false);
  });
});

describe('SettingsMailer: the last try with the system email, for the admin page', () => {
  async function build(behaviour: { fail: Error | null }) {
    const t = await createTestDb();
    await t.db
      .insertInto('system_settings')
      .values({
        key: 'system_email_config',
        value: JSON.stringify({ host: 'smtp.example.com', user: 'sys', pass: encrypt('pw', KEY) }),
      })
      .execute();
    const mailer = new SettingsMailer(t.db, KEY, log, {
      resolve: async () => ['93.184.216.34'],
      createTransport: () => ({
        sendMail: async () => {
          if (behaviour.fail) throw behaviour.fail;
        },
        verify: async () => {
          if (behaviour.fail) throw behaviour.fail;
        },
        close: () => {},
      }),
    });
    return { t, mailer };
  }
  const mail = { to: 'a@example.com', subject: 's', text: 't' };

  it('remembers a failed send or test, as the server said it, and forgets it once one works', async () => {
    const behaviour = {
      fail: new Error('Error upgrading connection with STARTTLS: 502 5.5.1 not implemented'),
    };
    const { t, mailer } = await build(behaviour);
    try {
      expect(mailer.lastFailure()).toBeNull();
      await expect(mailer.send(mail)).rejects.toThrow('STARTTLS');
      expect(mailer.lastFailure()).toMatchObject({
        message: 'Error upgrading connection with STARTTLS: 502 5.5.1 not implemented',
      });
      expect(Number.isNaN(Date.parse(mailer.lastFailure()?.at ?? ''))).toBe(false);
      behaviour.fail = null as unknown as Error;
      await mailer.verify();
      expect(mailer.lastFailure()).toBeNull();
      behaviour.fail = new Error('connect ECONNREFUSED');
      await expect(mailer.verify()).rejects.toThrow('ECONNREFUSED');
      expect(mailer.lastFailure()).not.toBeNull();
      mailer.clearFailure();
      expect(mailer.lastFailure()).toBeNull();
    } finally {
      await t.close();
    }
  });

  it('does not take a refused recipient for a failing server', async () => {
    const refused = Object.assign(new Error('550 no such user'), { code: 'EENVELOPE' });
    const { t, mailer } = await build({ fail: refused });
    try {
      await expect(mailer.send(mail)).rejects.toThrow('550');
      expect(mailer.lastFailure()).toBeNull();
    } finally {
      await t.close();
    }
  });
});

it('at start, only a system email whose server offers no encryption is warned about', async () => {
  const said = async (error: string | null, configured = true) => {
    const warn = vi.fn();
    const verify = vi.fn(async () => {
      if (error) throw new Error(error);
    });
    await warnPlainTextRelay({ send: async () => {}, configured: async () => configured, verify }, { warn });
    return { lines: warn.mock.calls.length, tried: verify.mock.calls.length };
  };
  const refusal = 'Error upgrading connection with STARTTLS: 502 not here';
  expect(await said(refusal)).toEqual({ lines: 1, tried: 1 });
  expect(await said('Invalid login: 535')).toEqual({ lines: 0, tried: 1 });
  expect(await said(null)).toEqual({ lines: 0, tried: 1 });
  expect(await said(refusal, false)).toEqual({ lines: 0, tried: 0 });
});
