import { createLogger } from '@plimail/core';
import { describe, expect, it } from 'vitest';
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
