import { describe, expect, it } from 'vitest';
import {
  addressesOf,
  decide,
  inPeriod,
  isNoReplySender,
  localDate,
  parseHeaderBlock,
  replySubject,
  threadingHeaders,
} from './rules.ts';

const OWN = ['ann@example.org', 'ann@work.example'];

/** A plain personal message to Ann, plus or minus some header lines. */
function head(extra: string[] = [], drop: string[] = []): string {
  const base = [
    'Return-Path: <bob@example.net>',
    'From: Bob <bob@example.net>',
    'To: Ann <ann@example.org>',
    'Subject: Lunch?',
    'Message-ID: <m1@example.net>',
    'Content-Type: text/plain; charset=utf-8',
  ].filter((l) => !drop.some((d) => l.toLowerCase().startsWith(`${d.toLowerCase()}:`)));
  return `${[...base, ...extra].join('\r\n')}\r\n\r\nbody\r\nList-Id: not a header\r\n`;
}

const verdict = (raw: string) => decide(parseHeaderBlock(raw), { ownAddresses: OWN });

describe('decide', () => {
  it('replies to a personal message, to the sender, naming the address it was sent to', () => {
    expect(verdict(head())).toEqual({
      reply: true,
      sender: 'bob@example.net',
      from: 'bob@example.net',
      recipient: 'ann@example.org',
    });
  });

  it('counts an alias and Cc as a direct recipient, any case, folded lines too', () => {
    expect(verdict(head(['Cc: x@y.example,\r\n "Work" <ANN@Work.Example>'], ['to']))).toMatchObject({
      reply: true,
      recipient: 'ann@work.example',
    });
  });

  it.each([
    ['no sender', head([], ['from']), 'no_sender'],
    ['two senders', head(['From: a@x.example, b@y.example'], ['from']), 'no_sender'],
    ['own address', head(['From: ann@example.org'], ['from']), 'own_address'],
    ['an alias', head(['From: "Me" <Ann@Work.example>'], ['from']), 'own_address'],
    ['noreply', head(['From: noreply@shop.example'], ['from']), 'no_reply_sender'],
    ['no-reply', head(['From: Shop <no-reply@shop.example>'], ['from']), 'no_reply_sender'],
    ['do-not-reply', head(['From: do-not-reply@shop.example'], ['from']), 'no_reply_sender'],
    ['mailer-daemon', head(['From: MAILER-DAEMON@mx.example'], ['from']), 'no_reply_sender'],
    ['postmaster', head(['From: postmaster@mx.example'], ['from']), 'no_reply_sender'],
    ['list -request', head(['From: users-request@lists.example'], ['from']), 'no_reply_sender'],
    [
      'bounce return path',
      head(['Return-Path: <bounces+123@mail.example>'], ['return-path']),
      'no_reply_sender',
    ],
    ['Auto-Submitted auto-replied', head(['Auto-Submitted: auto-replied']), 'auto_submitted'],
    ['Auto-Submitted auto-generated', head(['Auto-Submitted: Auto-Generated; foo']), 'auto_submitted'],
    ['Precedence list', head(['Precedence: list']), 'precedence'],
    ['Precedence bulk', head(['Precedence: BULK']), 'precedence'],
    ['Precedence junk', head(['Precedence: junk']), 'precedence'],
    ['List-Id', head(['List-Id: Users <users.lists.example>']), 'mailing_list'],
    ['List-Unsubscribe', head(['List-Unsubscribe: <mailto:u@lists.example>']), 'mailing_list'],
    ['List-Post', head(['List-Post: <mailto:users@lists.example>']), 'mailing_list'],
    ['X-Auto-Response-Suppress', head(['X-Auto-Response-Suppress: OOF, AutoReply']), 'suppressed'],
    ['null Return-Path', head(['Return-Path: <>'], ['return-path']), 'null_return_path'],
    ['Bcc only', head(['To: team@example.org'], ['to']), 'not_direct_recipient'],
    ['no To', head([], ['to']), 'not_direct_recipient'],
    [
      'display name looks like us',
      head(['To: "ann@example.org" <other@example.org>'], ['to']),
      'not_direct_recipient',
    ],
    ['spam flag', head(['X-Spam-Flag: YES']), 'spam'],
    ['spam status', head(['X-Spam-Status: Yes, score=9.1']), 'spam'],
    [
      'delivery report',
      head(['Content-Type: multipart/report; report-type=delivery-status'], ['content-type']),
      'report',
    ],
  ])('skips %s', (_name, raw, reason) => {
    expect(verdict(raw)).toEqual({ reply: false, reason });
  });

  it('replies to the envelope sender (Return-Path), not to the From', () => {
    expect(verdict(head(['Return-Path: <envelope@mta.example>'], ['return-path']))).toEqual({
      reply: true,
      sender: 'envelope@mta.example',
      from: 'bob@example.net',
      recipient: 'ann@example.org',
    });
  });

  it('skips a message with no Return-Path (copied in, never delivered), or ours as envelope sender', () => {
    expect(verdict(head([], ['return-path']))).toEqual({ reply: false, reason: 'no_return_path' });
    expect(verdict(head(['Return-Path: <ann@work.example>'], ['return-path']))).toEqual({
      reply: false,
      reason: 'own_address',
    });
  });

  it('replies when Auto-Submitted is "no" and Precedence is something else', () => {
    expect(verdict(head(['Auto-Submitted: no', 'Precedence: first-class'])).reply).toBe(true);
  });

  it('only reads the header block', () => {
    expect(verdict(head()).reply).toBe(true); // the body holds a List-Id line
  });
});

describe('addresses', () => {
  it('takes the address in brackets, a bare one, and drops groups and comments', () => {
    expect(
      addressesOf(
        '"Doe, John" <J@X.example>, k@y.example (Kay), team: a@z.example, b@z.example;, undisclosed-recipients:;',
      ),
    ).toEqual(['j@x.example', 'k@y.example', 'a@z.example', 'b@z.example']);
  });

  it('knows the robots', () => {
    expect(isNoReplySender('noreply+abc@x.example')).toBe(true);
    expect(isNoReplySender('owner-users@x.example')).toBe(true);
    expect(isNoReplySender('nora@x.example')).toBe(false);
    expect(isNoReplySender('replyto@x.example')).toBe(false);
  });
});

describe('period', () => {
  const p = { startDate: '2026-12-20', endDate: '2026-12-31', timeZone: 'Europe/Zurich' };

  it('counts whole days in the time zone, both ends inclusive', () => {
    // 23:30 UTC on the 19th is already the 20th in Zurich
    expect(inPeriod(p, new Date('2026-12-19T23:30:00Z'))).toBe(true);
    expect(inPeriod(p, new Date('2026-12-19T22:30:00Z'))).toBe(false);
    expect(inPeriod(p, new Date('2026-12-31T22:59:00Z'))).toBe(true);
    expect(inPeriod(p, new Date('2026-12-31T23:00:00Z'))).toBe(false);
  });

  it('leaves an open end open', () => {
    expect(inPeriod({ ...p, endDate: null }, new Date('2030-01-01T00:00:00Z'))).toBe(true);
    expect(inPeriod({ ...p, startDate: null }, new Date('2000-01-01T00:00:00Z'))).toBe(true);
  });

  it('reads an unknown zone as UTC', () => {
    expect(localDate(new Date('2026-12-19T23:30:00Z'), 'Nowhere/Else')).toBe('2026-12-19');
  });
});

describe('reply', () => {
  it('uses the custom subject, or Re: once', () => {
    expect(replySubject({ subjectMode: 'custom', subject: 'Away' }, 'Lunch?')).toBe('Away');
    expect(replySubject({ subjectMode: 'reply', subject: 'Away' }, 'Lunch?')).toBe('Re: Lunch?');
    expect(replySubject({ subjectMode: 'reply', subject: '' }, 'RE: Lunch?')).toBe('RE: Lunch?');
    expect(replySubject({ subjectMode: 'custom', subject: '' }, 'Lunch?')).toBe('Re: Lunch?');
    expect(replySubject({ subjectMode: 'reply', subject: '' }, 'a\r\nBcc: x')).toBe('Re: a Bcc: x');
  });

  it('threads on the Message-ID and keeps the references', () => {
    const h = parseHeaderBlock(head(['References: <a@x> <b@x>']));
    expect(threadingHeaders(h)).toEqual({
      'In-Reply-To': '<m1@example.net>',
      References: '<a@x> <b@x> <m1@example.net>',
    });
    expect(threadingHeaders(parseHeaderBlock(head([], ['message-id'])))).toEqual({});
  });
});
