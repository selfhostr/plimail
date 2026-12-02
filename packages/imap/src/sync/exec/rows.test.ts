import type { FetchMessageObject, MessageStructureObject } from 'imapflow';
import { describe, expect, it } from 'vitest';
import {
  capField,
  detectAttachments,
  detectBulk,
  fetchQueries,
  flagsOf,
  MAX_HEADER_FIELD,
  rowFromEnvelope,
  rowFromHeaders,
} from './rows.ts';

const latin1 = (s: string) => Buffer.from(s, 'latin1');
const msg = (o: Partial<FetchMessageObject>): FetchMessageObject =>
  ({ seq: 1, uid: 7, ...o }) as FetchMessageObject;

describe('rowFromHeaders', () => {
  it('decodes raw 8-bit and encoded-word headers', () => {
    const headers = latin1(
      'From: Jos\xe9 Garc\xeda <jose@example.test>\r\n' +
        'To: =?UTF-8?B?Sm9zw6kgR2FyY8OtYQ==?= <jose@example.test>\r\n' +
        'Subject: Caf\xe9 =?ISO-8859-1?Q?caf=E9?=\r\n' +
        'Message-ID: <a@x>\r\nList-Unsubscribe: <mailto:u@x>\r\n\r\n',
    );
    const row = rowFromHeaders(
      msg({
        headers,
        flags: new Set(['\\Seen', '\\Recent']),
        internalDate: new Date('2026-01-02T00:00:00Z'),
      }),
      false,
    );
    expect(row).toMatchObject({
      uid: 7,
      messageId: '<a@x>',
      subject: 'Café café',
      fromName: 'José García',
      fromEmail: 'jose@example.test',
      to: [{ name: 'José García', email: 'jose@example.test' }],
      flags: ['\\Seen'],
      isRead: true,
      isStarred: false,
      isBulk: true,
      listUnsubscribe: '<mailto:u@x>',
      providerMsgid: null,
    });
    expect(row.date.toISOString()).toBe('2026-01-02T00:00:00.000Z');
  });

  it('removes NUL bytes and caps runaway fields', () => {
    const long = 'x'.repeat(MAX_HEADER_FIELD + 20);
    const headers = latin1(`From: ${long}@e.test\r\nSubject: a\u0000b\r\n\r\n`);
    const row = rowFromHeaders(msg({ headers }), false);
    expect(row.subject).toBe('ab');
    expect(row.fromEmail.length).toBe(MAX_HEADER_FIELD);
  });

  it('caps a 10 000 character subject without splitting a trailing emoji (INV-14)', () => {
    const subject = `${'s'.repeat(9_999)}😀`;
    const row = rowFromHeaders(msg({ headers: latin1(`Subject: ${subject}\r\n\r\n`) }), false);
    expect(row.subject.length).toBeLessThanOrEqual(MAX_HEADER_FIELD);
    expect(row.subject).toBe('s'.repeat(MAX_HEADER_FIELD));
    const env = rowFromEnvelope(
      msg({ envelope: { subject: `a\u0000${'e'.repeat(MAX_HEADER_FIELD - 1)}😀` } as never }),
      false,
    );
    expect(env.subject).toBe('a' + 'e'.repeat(MAX_HEADER_FIELD - 1));
  });

  it('keeps the provider id only for label stores', () => {
    const m = msg({ headers: latin1('Subject: s\r\n\r\n'), emailId: 'g-1' });
    expect(rowFromHeaders(m, true).providerMsgid).toBe('g-1');
    expect(rowFromHeaders(m, false).providerMsgid).toBeNull();
  });

  it("keeps Gmail's thread id only for label stores, and asks for it only there", () => {
    const m = msg({ headers: latin1('Subject: s\r\n\r\n'), threadId: '1771' });
    expect(rowFromHeaders(m, true).providerThreadId).toBe('1771');
    expect(rowFromHeaders(m, false).providerThreadId).toBeNull();
    expect(rowFromEnvelope(msg({ envelope: {}, threadId: '1771' }), true).providerThreadId).toBe('1771');
    // THREADID on a server that merely has OBJECTID is not asked for: Gmail's is the one trusted.
    for (const q of Object.values(fetchQueries(true))) expect(q.threadId).toBe(true);
    for (const q of Object.values(fetchQueries(false))) expect(q.threadId).toBeUndefined();
  });
});

describe('rowFromEnvelope', () => {
  it('builds a row from the envelope alone', () => {
    const row = rowFromEnvelope(
      msg({
        envelope: { subject: 'Hi', from: [{ address: 'bob@e.test' }], messageId: '<m@e>' },
        flags: new Set(['\\Flagged']),
      }),
      false,
    );
    expect(row).toMatchObject({ subject: 'Hi', fromName: 'bob', fromEmail: 'bob@e.test', isStarred: true });
  });
});

describe('flagsOf', () => {
  it('drops the session-only \\Recent flag', () => {
    expect(flagsOf({ flags: new Set(['\\Recent', '\\Seen', '$Label1']) })).toEqual(['\\Seen', '$Label1']);
    expect(flagsOf({})).toEqual([]);
  });
});

describe('detectAttachments', () => {
  const leaf = (type: string, extra: Partial<MessageStructureObject> = {}) =>
    ({ part: '1', type, ...extra }) as MessageStructureObject;
  const multi = (...childNodes: MessageStructureObject[]) =>
    ({ part: '', type: 'multipart/mixed', childNodes }) as MessageStructureObject;

  it('sees an explicit attachment', () => {
    expect(
      detectAttachments(multi(leaf('text/plain'), leaf('image/png', { disposition: 'attachment' }))),
    ).toBe(true);
  });
  it('sees a named text part next to the body', () => {
    expect(
      detectAttachments(multi(leaf('text/plain'), leaf('text/plain', { parameters: { name: 'a.txt' } }))),
    ).toBe(true);
  });
  it('a plain alternative is not an attachment', () => {
    expect(detectAttachments(multi(leaf('text/plain'), leaf('text/html')))).toBe(false);
    expect(detectAttachments(undefined)).toBe(false);
  });
});

describe('detectBulk', () => {
  it('reads list and precedence headers', () => {
    expect(detectBulk(latin1('List-Id: <l.e>\r\n\r\n'))).toBe(true);
    expect(detectBulk(latin1('Precedence: bulk\r\n\r\n'))).toBe(true);
    expect(detectBulk(latin1('Subject: List-Id: no\r\n\r\n'))).toBe(false);
  });
});

describe('sender and delivery addresses', () => {
  it('keeps a Sender distinct from From and the Delivered-To chain', () => {
    const headers = latin1(
      'From: Anna <anna@a.example>\r\nDelivered-To: Me@Example.org\r\nX-Original-To: <alias@example.org>, me@example.org\r\n\r\n',
    );
    const envelope = { sender: [{ name: 'List', address: 'bounce@list.example' }] };
    const row = rowFromHeaders(msg({ headers, envelope }), false);
    expect(row).toMatchObject({ senderName: 'List', senderEmail: 'bounce@list.example' });
    expect(row.deliveryAddresses).toEqual(['me@example.org', 'alias@example.org']);
    const same = rowFromHeaders(
      msg({ headers, envelope: { sender: [{ address: 'ANNA@a.example' }] } }),
      false,
    );
    expect(same).toMatchObject({ senderName: null, senderEmail: null });
  });
});

describe('capField', () => {
  it('never splits a surrogate pair', () => {
    const v = `${'a'.repeat(MAX_HEADER_FIELD - 1)}😀tail`;
    expect(capField(v)).toBe('a'.repeat(MAX_HEADER_FIELD - 1));
  });
});
