import { lab, mailpit } from '@plimail/lab';
import { describe, expect, it } from 'vitest';
import { buildMessage, type HtmlTools } from '../src/compose.ts';
import { validateSendInput } from '../src/input.ts';
import { type StagedError, sendWithRetry } from '../src/transport.ts';
import { bySubject, rawOf, smtpOptions, uniqueSubject } from './helpers.ts';

// Against the lab's Mailpit (SMTP 1025, chaos mode). `pnpm --filter @plimail/smtp test:lab`.

const html: HtmlTools = { sanitizeCompose: (h) => h, toText: (h) => h.replace(/<[^>]+>/g, '') };
const me = {
  fromName: 'Lab',
  fromEmail: 'u1@lab.test',
  replyTo: null,
  signature: null,
  plaintextEmail: false,
};

function message(subject: string) {
  return buildMessage(
    validateSendInput({
      accountId: 'a',
      to: ['u2@lab.test'],
      bcc: ['Hidden <u3@lab.test>'],
      subject,
      body: 'hello',
    }),
    me,
    html,
  );
}

/**
 * Chaos is a setting of the whole Mailpit, so every test holds the lab's lock while it runs (chaos is
 * reset on the way out). A test that does not use chaos still needs it: another run's chaos would refuse its mail.
 */
const locked = (fn: () => Promise<void>) => () => mailpit.exclusive(fn);

describe('sendWithRetry against Mailpit', () => {
  it(
    'delivers once, with Bcc in the envelope and not in the headers',
    locked(async () => {
      const subject = uniqueSubject('bcc');
      const built = message(subject);
      await sendWithRetry(
        { ...built.mail, envelope: built.envelope },
        { addresses: [], host: lab.host, options: smtpOptions },
      );
      const [found] = await bySubject(subject);
      expect(found).toBeDefined();
      const raw = await rawOf(found?.ID ?? '');
      // Mailpit prepends its own `Bcc:` line (envelope recipients missing from the headers), before
      // Return-Path; the message as sent must carry none, nor the display name.
      expect(raw.slice(raw.indexOf('Return-Path:'))).not.toMatch(/^Bcc:/im);
      expect(raw).not.toContain('Hidden');
      expect(found?.Bcc.map((b) => b.Address)).toEqual(['u3@lab.test']);
    }),
  );

  it(
    'retries a 421 refused before MAIL FROM and delivers exactly once',
    locked(async () => {
      const subject = uniqueSubject('421-auth');
      const built = message(subject);
      await mailpit.chaos(421, 'Authentication');
      const waits: number[] = [];
      await sendWithRetry(built.mail, {
        addresses: [],
        host: lab.host,
        options: smtpOptions,
        // The server recovers during the wait.
        sleep: async (ms) => {
          waits.push(ms);
          await mailpit.resetChaos();
        },
      });
      expect(waits).toHaveLength(1);
      expect(waits[0]).toBeGreaterThanOrEqual(3_000);
      expect(await bySubject(subject)).toHaveLength(1);
    }),
  );

  it(
    'gives up after two retries when the server stays busy',
    locked(async () => {
      const subject = uniqueSubject('421-busy');
      await mailpit.chaos(421, 'Authentication');
      const waits: number[] = [];
      const err = (await sendWithRetry(message(subject).mail, {
        addresses: [],
        host: lab.host,
        options: smtpOptions,
        sleep: async (ms) => void waits.push(ms),
      }).catch((e) => e)) as StagedError;
      expect(err.responseCode).toBe(421);
      expect(err.smtpStage).toEqual({ mailFromSent: false, bodyStarted: false });
      expect(waits).toHaveLength(2);
      expect(await bySubject(subject)).toHaveLength(0);
    }),
  );

  it(
    'never retries a 421 once MAIL FROM went out',
    locked(async () => {
      const subject = uniqueSubject('421-sender');
      await mailpit.chaos(421, 'Sender');
      const waits: number[] = [];
      const err = (await sendWithRetry(message(subject).mail, {
        addresses: [],
        host: lab.host,
        options: smtpOptions,
        sleep: async (ms) => void waits.push(ms),
      }).catch((e) => e)) as StagedError;
      expect(err.responseCode).toBe(421);
      expect(err.smtpStage?.mailFromSent).toBe(true);
      expect(waits).toEqual([]);
    }),
  );

  it(
    'fails over from an address that refuses the connection',
    locked(async () => {
      const subject = uniqueSubject('failover');
      const built = message(subject);
      // 192.0.2.1 (TEST-NET-1, RFC 5737) never answers: a connection timeout before MAIL FROM.
      await sendWithRetry(built.mail, {
        addresses: ['192.0.2.1', lab.host],
        host: lab.host,
        options: smtpOptions,
      });
      expect(await bySubject(subject)).toHaveLength(1);
    }),
  );
});
