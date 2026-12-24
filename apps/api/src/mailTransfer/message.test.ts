import { judgeSender, stampOf } from '@plimail/mime';
import { describe, expect, it } from 'vitest';
import {
  flagsOf,
  headerText,
  internalDateOf,
  MAX_IMPORT_MESSAGE_BYTES,
  messageIdOf,
  prepareMessage,
  toCrlf,
} from './message.ts';

const b64 = (s: string | Buffer) => Buffer.from(s).toString('base64');

/** The message after the header the import writes. */
const withoutTop = (raw: Buffer) => {
  const text = raw.toString();
  expect(text).toMatch(/^X-Plimail-Imported: [^\r\n]+\r\n/);
  return text.slice(text.indexOf('\n') + 1);
};

describe('mbox import: one message', () => {
  it('gives lone LF line ends a CR and leaves CRLF alone', () => {
    expect(toCrlf(Buffer.from('a\nb\r\nc\n')).toString()).toBe('a\r\nb\r\nc\r\n');
    const crlf = Buffer.from('a\r\nb\r\n');
    expect(toCrlf(crlf)).toBe(crlf);
  });

  it('reads the Message-ID of the header block only, with angle brackets', () => {
    const h = headerText(toCrlf(Buffer.from('Subject: x\nMessage-ID:\n <a@b>\n\nMessage-ID: <body@x>\n')));
    expect(messageIdOf(h)).toBe('<a@b>');
    expect(messageIdOf('Message-Id: bare@host')).toBe('<bare@host>');
    expect(messageIdOf('Subject: none')).toBeNull();
  });

  it('reads the flags mbox writers keep in headers', () => {
    expect(flagsOf('Status: RO\r\nX-Status: AF')).toEqual(['\\Seen', '\\Answered', '\\Flagged']);
    expect(flagsOf('Status: O')).toEqual([]);
    expect(flagsOf('X-Mozilla-Status: 0005')).toEqual(['\\Seen', '\\Flagged']);
    expect(flagsOf('X-Gmail-Labels: Archived,Opened,Starred')).toEqual(['\\Seen', '\\Flagged']);
    expect(flagsOf('X-Gmail-Labels: Inbox,Unread,Opened')).toEqual([]);
    expect(flagsOf('Subject: nothing said')).toEqual([]);
  });

  it('keeps a plausible Date header as the internal date', () => {
    expect(internalDateOf('Date: Wed, 05 Mar 2014 10:00:00 +0000')?.toISOString()).toBe(
      '2014-03-05T10:00:00.000Z',
    );
    expect(internalDateOf('Date: not a date')).toBeUndefined();
    expect(internalDateOf('Date: Thu, 01 Jan 1900 00:00:00 +0000')).toBeUndefined();
    expect(internalDateOf('Subject: x')).toBeUndefined();
    const inDays = (n: number) => `Date: ${new Date(Date.now() + n * 86_400_000).toUTCString()}`;
    expect(internalDateOf(inDays(0.5))).toBeDefined();
    expect(internalDateOf(inDays(3))).toBeUndefined();
  });

  it('prepares a message: CRLF, its own Message-ID, its flags', () => {
    const p = prepareMessage(b64('From: a@x\nMessage-ID: <m1@x>\nStatus: RO\n\nHello\n'));
    expect(p).toMatchObject({ ok: true, messageId: '<m1@x>', madeId: false, flags: ['\\Seen'] });
    if (p.ok)
      expect(withoutTop(p.raw)).toBe('From: a@x\r\nMessage-ID: <m1@x>\r\nStatus: RO\r\n\r\nHello\r\n');
  });

  it('writes on top that it is an import, so that no header of the file counts as the server’s', () => {
    const p = prepareMessage(
      b64(
        'Authentication-Results: mx.example.ch; dmarc=pass header.from=bank.example\nReceived: from a.example by mx.example.ch\nFrom: a@bank.example\n\nHello\n',
      ),
    );
    if (!p.ok) throw new Error('expected ok');
    const stamp = stampOf(p.raw, 'a@bank.example');
    expect(stamp.receivedBy).toBeNull();
    expect(judgeSender(stamp, { trusted: 'mx.example.ch', junk: false })).toMatchObject({
      verified: false,
      reason: 'imported',
    });
  });

  it('gives a message without Message-ID one made from its bytes, the same every time', () => {
    const one = prepareMessage(b64('From: a@x\nSubject: no id\n\nbody\n'));
    const again = prepareMessage(b64('From: a@x\r\nSubject: no id\r\n\r\nbody\r\n'));
    const other = prepareMessage(b64('From: a@x\nSubject: no id\n\nother body\n'));
    if (!one.ok || !again.ok || !other.ok) throw new Error('expected ok');
    expect(one.madeId).toBe(true);
    expect(one.messageId).toMatch(/^<[0-9a-f]{64}@import\.plimail\.invalid>$/);
    expect(again.messageId).toBe(one.messageId);
    expect(other.messageId).not.toBe(one.messageId);
    expect(withoutTop(one.raw)).toBe(
      `Message-ID: ${one.messageId}\r\nFrom: a@x\r\nSubject: no id\r\n\r\nbody\r\n`,
    );
  });

  it('refuses what is not a message, with a reason instead of throwing', () => {
    expect(prepareMessage('not base64!')).toMatchObject({ ok: false, code: 'invalid' });
    expect(prepareMessage(b64('just some text\nwithout headers\n'))).toMatchObject({
      ok: false,
      code: 'invalid',
    });
    expect(prepareMessage(b64('X-Only: a field nobody needs\n\nbody'))).toMatchObject({
      ok: false,
      code: 'invalid',
    });
    expect(prepareMessage('')).toMatchObject({ ok: false, code: 'invalid' });
  });

  it('refuses a message over 25 MB', () => {
    const big = Buffer.alloc(MAX_IMPORT_MESSAGE_BYTES + 1, 0x61);
    Buffer.from('From: a@x\n\n').copy(big);
    expect(prepareMessage(big.toString('base64'))).toMatchObject({ ok: false, code: 'too_large' });
    const fits = Buffer.alloc(MAX_IMPORT_MESSAGE_BYTES, 0x61);
    Buffer.from('From: a@x\n\n').copy(fits);
    expect(prepareMessage(fits.toString('base64'))).toMatchObject({ ok: true });
  });
});
