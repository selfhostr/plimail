import { createLogger } from '@plimail/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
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
