import { SmtpDisabledError } from '@plimail/smtp';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { smtpInviteMailer } from './mailer.ts';

afterEach(() => vi.unstubAllEnvs());

describe('smtpInviteMailer', () => {
  it('with SMTP_DISABLED, mails no iTIP: no account read, no host resolved', async () => {
    const store = { find: vi.fn(async () => null) };
    const resolveHost = vi.fn(async () => ['192.0.2.1']);
    const mailer = smtpInviteMailer({
      store,
      policy: { get: async () => ({ allowInsecureTls: false }) },
      encryptionKey: '00'.repeat(32),
      log: { warn: () => {} },
      resolveHost,
    });
    vi.stubEnv('SMTP_DISABLED', '1');
    for (const method of ['REQUEST', 'REPLY', 'CANCEL']) {
      await expect(
        mailer.sendItip({
          userId: 'u1',
          accountId: 'a1',
          from: { address: 'ann@example.org', name: null },
          to: ['bob@example.org'],
          subject: 's',
          text: 't',
          messageId: '<m@x>',
          icalEvent: { method, content: 'BEGIN:VCALENDAR', filename: 'invite.ics' },
        } as never),
      ).rejects.toBeInstanceOf(SmtpDisabledError);
    }
    expect(store.find).not.toHaveBeenCalled();
    expect(resolveHost).not.toHaveBeenCalled();
  });
});
