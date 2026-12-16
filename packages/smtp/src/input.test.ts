import { describe, expect, it } from 'vitest';
import { userSmtpMessage } from './errors.ts';
import { missingSendFields, validateSendInput } from './input.ts';

const base = { accountId: 'a', to: ['b@example.test'] };
const fails = (body: object) => {
  try {
    validateSendInput(body);
  } catch (err) {
    return [(err as { status: number }).status, (err as Error).message];
  }
  return null;
};

describe('validateSendInput: the original handled', () => {
  it('keeps a well formed `handled` and drops anything else', () => {
    const handled = { messageId: 'm1', kind: 'forward' };
    expect(validateSendInput({ ...base, handled }).handled).toEqual(handled);
    for (const bad of [{ messageId: 'm1', kind: 'delete' }, { kind: 'reply' }, 'reply', null]) {
      expect('handled' in validateSendInput({ ...base, handled: bad })).toBe(false);
    }
  });
});

describe('validateSendInput', () => {
  it('needs an account and a recipient first', () => {
    expect(missingSendFields({ accountId: 'a', to: [] })).toBe('accountId and to required');
    for (const to of [{}, 5, true]) {
      expect(missingSendFields({ accountId: 'a', to })).toBe('accountId and to required');
    }
    expect(fails({ to: ['x@y'] })).toEqual([400, 'accountId and to required']);
  });

  it('checks each recipient with its own name and index', () => {
    expect(fails({ ...base, to: 'b@x' })).toEqual([400, 'to must be an array']);
    expect(fails({ ...base, cc: ['ok@x', ' '] })).toEqual([400, 'cc[1] is empty or not a string']);
    expect(fails({ ...base, bcc: ['a@x\r\nBcc: z@x'] })).toEqual([400, 'bcc[0] contains invalid characters']);
    expect(fails({ ...base, to: ['@x'] })).toEqual([400, 'to[0] is not a valid email address']);
    expect(fails({ ...base, to: ['x@'] })).toEqual([400, 'to[0] is not a valid email address']);
  });

  it('caps To, Cc and Bcc together at 100 addresses', () => {
    const many = (n: number, d: string) => Array.from({ length: n }, (_, i) => `r${i}@${d}.test`);
    expect(fails({ ...base, to: many(40, 't'), cc: many(30, 'c'), bcc: many(30, 'b') })).toBeNull();
    expect(fails({ ...base, to: many(40, 't'), cc: many(30, 'c'), bcc: many(31, 'b') })).toEqual([
      400,
      'Too many recipients (max 100)',
    ]);
    // A syntax error still names its entry first.
    expect(fails({ ...base, to: [...many(200, 't'), '@x'] })).toEqual([
      400,
      'to[200] is not a valid email address',
    ]);
  });

  it('takes exactly one mailbox per entry, so a list in one entry cannot pass the cap', () => {
    expect(fails({ ...base, to: ['a@x.test, b@y.test'] })).toEqual([
      400,
      'to[0] must be exactly one address',
    ]);
    expect(fails({ ...base, cc: ['a@x.test; b@y.test'] })).toEqual([
      400,
      'cc[0] must be exactly one address',
    ]);
    expect(fails({ ...base, bcc: ['team: a@x.test, b@y.test;'] })).toEqual([
      400,
      'bcc[0] must be exactly one address',
    ]);
    expect(fails({ ...base, to: ['team:; x@y.test'] })).not.toBeNull();
    expect(fails({ ...base, to: ['"a,b"@x.test'] })).toEqual([400, 'to[0] is not a valid email address']);
    // 100 entries holding 200 addresses: refused, where the old check counted 100.
    const pairs = Array.from({ length: 100 }, (_, i) => `r${i}@a.test, s${i}@b.test`);
    expect(fails({ ...base, to: pairs })).toEqual([400, 'to[0] must be exactly one address']);
  });

  it('writes each entry back as one unambiguous mailbox', () => {
    const got = validateSendInput({
      ...base,
      to: ['Bob <bob@example.test>', '<c@example.test>', ' d@example.test '],
      cc: ['"Doe, John" <j@example.test>', 'Ann "the" Q <q@example.test>'],
      bcc: ['Zoë <z@example.test>'],
    });
    expect(got.to).toEqual(['Bob <bob@example.test>', 'c@example.test', 'd@example.test']);
    expect(got.cc).toEqual(['"Doe, John" <j@example.test>', 'Ann the Q <q@example.test>']);
    expect(got.bcc).toEqual(['Zoë <z@example.test>']);
  });

  it('takes a PGP message only where the caller allows it, with nothing in the clear beside it', () => {
    const armored = '-----BEGIN PGP MESSAGE-----\n\nwcBMA0\n=abcd\n-----END PGP MESSAGE-----';
    const signature = '-----BEGIN PGP SIGNATURE-----\n\niQEz\n=abcd\n-----END PGP SIGNATURE-----';
    const allowed = (b: unknown) => validateSendInput(b, { allowPgp: true });
    expect(allowed({ ...base, pgp: { encrypted: armored } }).pgp).toEqual({
      kind: 'encrypted',
      armored: `${armored.replace(/\n/g, '\r\n')}\r\n`,
    });
    const entity = Buffer.from('Content-Type: text/plain\r\n\r\nbonjour');
    expect(
      allowed({ ...base, pgp: { signed: { content: entity.toString('base64'), signature } } }).pgp,
    ).toEqual({
      kind: 'signed',
      content: entity,
      signature: signature.replace(/\n/g, '\r\n'),
    });
    expect(allowed({ ...base, pgp: null }).pgp).toBeUndefined();
    // A scheduled message and a draft keep refusing it: their content would be stored.
    expect(fails({ ...base, pgp: { encrypted: armored } })).toEqual([
      400,
      'Encrypted messages are not supported yet',
    ]);
    for (const extra of [
      { attachments: [{ filename: 'a', content: 'eA==' }] },
      { forwardedMessages: ['11111111-1111-4111-8111-111111111111'] },
    ]) {
      expect(() => allowed({ ...base, ...extra, pgp: { encrypted: armored } })).toThrow(
        /inside the encryption/,
      );
    }
    for (const pgp of [
      { encrypted: 'hello' },
      'x',
      {},
      { encrypted: armored.replace('wcBMA0', 'wcBMé0') },
      { signed: { content: '@@@', signature } },
      { signed: { content: entity.toString('base64'), signature: 'not a signature' } },
      { signed: 'x' },
    ]) {
      expect(() => allowed({ ...base, pgp }), JSON.stringify(pgp)).toThrow(/OpenPGP|signed/);
    }
  });

  it('refuses a PGP field instead of sending an empty body', () => {
    expect(fails({ ...base, pgp: { encrypted: '-----BEGIN PGP MESSAGE-----' } })).toEqual([
      400,
      'Encrypted messages are not supported yet',
    ]);
    expect(fails({ ...base, pgp: null })).toBeNull();
  });

  it('bounds attachments', () => {
    expect(
      fails({ ...base, attachments: Array.from({ length: 101 }, () => ({ filename: 'a', content: '' })) }),
    ).toEqual([400, 'Too many attachments (max 100)']);
    expect(fails({ ...base, attachments: [{ filename: 'a', content: 'A'.repeat(35_000_000) }] })).toEqual([
      400,
      'Total attachment size exceeds 25 MB',
    ]);
    expect(fails({ ...base, attachments: [{ filename: ' ', content: '' }] })).toEqual([
      400,
      'attachments[0].filename is required',
    ]);
    expect(fails({ ...base, attachments: [{ filename: 'a', content: 1 }] })).toEqual([
      400,
      'attachments[0].content must be a base64 string',
    ]);
    expect(
      fails({ ...base, forwardedMessages: Array.from({ length: 21 }, () => crypto.randomUUID()) }),
    ).toEqual([400, 'Too many forwarded messages (max 20)']);
    expect(fails({ ...base, forwardedAttachments: [{ messageId: 'nope', part: '2' }] })).toEqual([
      400,
      'forwardedAttachments[0].messageId is invalid',
    ]);
    const id = crypto.randomUUID();
    for (const contentId of ['', 'a b@x', '<a@x>', 'a"@x', 'a\r\n@x', 'x'.repeat(251), 7]) {
      expect(fails({ ...base, forwardedAttachments: [{ messageId: id, part: '2', contentId }] })).toEqual([
        400,
        'forwardedAttachments[0].contentId is invalid',
      ]);
    }
    expect(
      fails({ ...base, forwardedAttachments: [{ messageId: id, part: 'rfc822', contentId: 'a@x' }] }),
    ).toEqual([400, 'forwardedAttachments[0].contentId is invalid']);
    expect(
      validateSendInput({
        ...base,
        forwardedAttachments: [
          { messageId: id, part: '1.2', contentId: 'logo.png@01DB' },
          { messageId: id, part: '3' },
        ],
      }).forwardedAttachments,
    ).toEqual([
      { messageId: id, part: '1.2', contentId: 'logo.png@01DB' },
      { messageId: id, part: '3' },
    ]);
  });

  it('checks the compose font', () => {
    const msg = 'composeFont must be { family, size } with a CSS font stack and a size such as "11px"';
    expect(fails({ ...base, composeFont: { family: 'Arial;}</style>' } })).toEqual([400, msg]);
    expect(fails({ ...base, composeFont: { size: '200px' } })).toEqual([400, msg]);
    expect(validateSendInput({ ...base, composeFont: { family: '', size: '' } }).composeFont).toBeUndefined();
  });

  it('normalizes the rest', () => {
    const input = validateSendInput({
      ...base,
      to: [' b@x '],
      subject: ' Hi\r\nBcc: z ',
      priority: 'urgent',
      readReceipt: 'yes',
      editedSignature: '',
    });
    expect(input).toMatchObject({
      to: ['b@x'],
      subject: 'HiBcc: z',
      priority: 'normal',
      readReceipt: false,
      editedSignature: null,
    });
    expect(validateSendInput(base).editedSignature).toBeUndefined();
  });
});

describe('userSmtpMessage', () => {
  it.each([
    ['connect ECONNREFUSED 10.0.0.1:587', 'Could not connect to the mail server. Check your SMTP settings.'],
    [
      'Invalid login: 535 5.7.8 bad credentials',
      'Authentication failed. Check your email account credentials.',
    ],
    [
      'Invalid greeting. response=421 4.7.0 Too many simultaneous connections',
      'The mail server has too many open connections from your network right now. Please try again in a minute.',
    ],
    ['451 4.7.94 throttled', 'The mail server is rate limiting sends. Please try again shortly.'],
    ['550 5.7.1 rejected as spam', 'Message was rejected by the mail server.'],
    ['self-signed certificate', 'Secure connection to the mail server failed. Check your TLS settings.'],
    ['something odd', 'Failed to send message. Please try again.'],
  ])('%s', (message, expected) => {
    expect(userSmtpMessage(new Error(message))).toBe(expected);
  });
});
