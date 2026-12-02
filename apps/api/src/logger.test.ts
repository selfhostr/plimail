import { createLogger, maskAddresses, serializeErr } from '@plimail/core';
import { describe, expect, it } from 'vitest';

function nodemailerError(): Error {
  const err = Object.assign(
    new Error("Can't send mail - all recipients were rejected: 550 <a@b.co>: no such user"),
    {
      code: 'EENVELOPE',
      responseCode: 550,
      response: '550 5.1.1 <a@b.co>: Recipient address rejected',
      rejected: ['a@b.co'],
      rejectedErrors: [{ recipient: 'a@b.co' }],
      command: 'RCPT TO',
      envelope: { from: 'me@x.yz', to: ['a@b.co'] },
    },
  );
  return Object.assign(new Error('delivery failed for c@d.ex', { cause: err }), { name: 'DeliveryError' });
}

describe('API logger', () => {
  it('writes no address of a nodemailer error, nor of its cause', () => {
    const lines: string[] = [];
    const log = createLogger({ logLevel: 'info' }, { write: (s) => void lines.push(s) });
    log.warn({ err: nodemailerError() }, 'send failed');
    log.error({ accountId: 'a1', err: nodemailerError() }, 'again');
    const out = lines.join('');
    expect(out).not.toMatch(/[a-d]@[b-y]\.[c-z]/);
    expect(out).not.toContain('rejected"');
    const o = JSON.parse(lines[0] as string);
    expect(o.err).toMatchObject({ name: 'DeliveryError', cause: { code: 'EENVELOPE', responseCode: 550 } });
    expect(o.err.cause.response).toBeUndefined();
    // The stack stays, for the line that failed, masked like the message it starts with.
    expect(o.err.stack).toMatch(/^DeliveryError: delivery failed for \[redacted\]\n\s+at /);
  });

  it('keeps the serializer on child loggers', () => {
    const lines: string[] = [];
    const log = createLogger({ logLevel: 'info' }, { write: (s) => void lines.push(s) });
    log.child({ scope: 'x' }).warn({ err: nodemailerError() }, 'child');
    expect(lines.join('')).not.toMatch(/[a-d]@[b-y]\.[c-z]/);
  });

  it("keeps imapflow's reason and an AggregateError's errors, masked", () => {
    const lines: string[] = [];
    const log = createLogger({ logLevel: 'info' }, { write: (s) => void lines.push(s) });
    const imap = Object.assign(new Error('Command failed'), {
      responseText: 'Mailbox for bob@example.org is over quota',
      serverResponseCode: 'OVERQUOTA',
      command: 'APPEND "Sent" {123}',
    });
    log.warn({ err: new AggregateError([imap, new Error('to x@y.zz')], 'both failed') }, 'imap');
    const o = JSON.parse(lines[0] as string);
    expect(o.err.errors[0]).toMatchObject({
      responseText: 'Mailbox for [redacted] is over quota',
      serverResponseCode: 'OVERQUOTA',
    });
    expect(o.err.errors[0].command).toBeUndefined();
    expect(o.err.errors[1].message).toBe('to [redacted]');
  });

  it("keeps core's redaction of secret and address fields", () => {
    const lines: string[] = [];
    const log = createLogger({ logLevel: 'info' }, { write: (s) => void lines.push(s) });
    log.info({ to: 'a@b.co', account: { password: 'hunter2' }, accountId: 'a1' }, 'fields');
    const o = JSON.parse(lines[0] as string);
    expect(o).toMatchObject({ to: '[redacted]', account: { password: '[redacted]' }, accountId: 'a1' });
  });

  it('passes non-errors through and masks addresses in text', () => {
    expect(serializeErr('boom')).toBe('boom');
    expect(serializeErr('for a@b.co')).toBe('for [redacted]');
    expect(maskAddresses('to <x@y.zz>, w@v.uk')).toBe('to <[redacted]>, [redacted]');
  });
});
