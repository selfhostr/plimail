import { createLogger, encrypt } from '@plimail/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTestDb } from '../testing/db.ts';
import { emptyDb } from '../testing.ts';
import { SettingsMailer, SMTP_DISABLED_MESSAGE, SystemEmailNotConfigured } from './mailer.ts';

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
      isPublicHost: async () => true,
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

  it("uses an admin's account when the user has none, only when asked to", async () => {
    const { t, user, account, froms, mailer } = await setup();
    try {
      const alice = await user('alice', false);
      const admin = await user('admin', true);
      await account(admin, 'admin@example.org');
      await expect(mailer.send(mail, { fallbackUserId: alice })).rejects.toBeInstanceOf(
        SystemEmailNotConfigured,
      );
      await mailer.send(mail, { fallbackUserId: alice, fallbackToAdmins: true });
      expect(froms).toEqual(['admin@example.org <admin@example.org>']);
      // The user's own account comes first.
      await account(alice, 'alice@example.org');
      await mailer.send(mail, { fallbackUserId: alice, fallbackToAdmins: true });
      expect(froms[1]).toBe('alice@example.org <alice@example.org>');
    } finally {
      await t.close();
    }
  });
});
