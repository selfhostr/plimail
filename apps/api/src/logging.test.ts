import { describe, expect, it } from 'vitest';
import { createApiLogger, safeErrorSerializer, scrubEmails } from './logging.ts';

function nodemailerError(): Error {
  const err = Object.assign(
    new Error("Can't send mail - all recipients were rejected: 550 <a@b.c>: no such user"),
    {
      code: 'EENVELOPE',
      responseCode: 550,
      response: '550 5.1.1 <a@b.c>: Recipient address rejected',
      rejected: ['a@b.c'],
      rejectedErrors: [{ recipient: 'a@b.c' }],
      command: 'RCPT TO',
      envelope: { from: 'me@x.y', to: ['a@b.c'] },
    },
  );
  return Object.assign(new Error('delivery failed for c@d.e', { cause: err }), { name: 'DeliveryError' });
}

describe('API logger', () => {
  it('writes no address of a nodemailer error, nor of its cause', () => {
    const lines: string[] = [];
    const log = createApiLogger({ logLevel: 'info' }, { write: (s) => void lines.push(s) });
    log.warn({ err: nodemailerError() }, 'send failed');
    log.error({ accountId: 'a1', err: nodemailerError() }, 'again');
    const out = lines.join('');
    expect(out).not.toMatch(/@/);
    expect(out).not.toContain('rejected"');
    const o = JSON.parse(lines[0] as string);
    expect(o.err).toMatchObject({ type: 'DeliveryError', cause: { code: 'EENVELOPE', responseCode: 550 } });
    expect(o.err.cause.response).toBeUndefined();
  });

  it('keeps the serializer on child loggers', () => {
    const lines: string[] = [];
    const log = createApiLogger({ logLevel: 'info' }, { write: (s) => void lines.push(s) });
    log.child({ scope: 'x' }).warn({ err: nodemailerError() }, 'child');
    expect(lines.join('')).not.toMatch(/@/);
  });

  it('passes non-errors through and masks addresses in text', () => {
    expect(safeErrorSerializer('boom')).toBe('boom');
    expect(scrubEmails('to <x@y.z>, w@v.u')).toBe('to <[email]>, [email]');
  });
});
