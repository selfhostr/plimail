import { describe, expect, it } from 'vitest';
import { parseHeadersOnly, parseMessage } from './index.ts';

const crlf = (s: string) => s.replace(/\r?\n/g, '\r\n');
const eml = (s: string) => new TextEncoder().encode(crlf(s));
/** Bytes from a latin1 string: every char code is one byte. */
const latin1 = (s: string) => Uint8Array.from(crlf(s), (c) => c.charCodeAt(0));

describe('headers', () => {
  it('decodes encoded-word subjects in two charsets', async () => {
    const m = await parseMessage(
      eml(`From: a@b.c
Subject: =?ISO-8859-1?Q?caf=E9?= =?UTF-8?B?w6l0w6k=?=
Content-Type: text/plain

x`),
    );
    expect(m.headers.subject).toBe('caféété');
    const m2 = await parseMessage(
      eml(`Subject: =?windows-1251?B?z/Do4uXy?=

x`),
    );
    expect(m2.headers.subject).toBe('Привет');
  });

  it('decodes a UTF-8 character split across adjacent encoded words, B or Q, whatever the charset case', () => {
    const subject = (s: string) => parseHeadersOnly(eml(`Subject: ${s}\n\nx`)).subject;
    // A broken word elsewhere in the header must not undo the join.
    expect(
      subject('=?UTF-8?Q?caf=C3?= =?UTF-8?Q?=A9_cr=C3=A8me?= and =?UTF-8?B?not base64!?= =?utf-8?q?end?='),
    ).toMatch(/^café crème and /);
    expect(subject('=?UTF-8?B?UHJpeCAxMCDi?=\n =?utf-8?B?gqwgbmV0?=')).toBe('Prix 10 € net');
    expect(subject('=?utf-8?Q?caf=C3?= =?UTF-8*fr?B?qQ==?=')).toBe('café');
    // Different charsets, or text between the words, stay apart.
    expect(subject('=?iso-8859-1?Q?caf=E9?= =?utf-8?Q?_=C3=A9?=')).toBe('café é');
    expect(subject('=?utf-8?Q?a?= b =?UTF-8?Q?c?=')).toBe('a b c');
    expect(parseHeadersOnly(eml('To: =?UTF-8?Q?Jos=C3?= =?utf-8?Q?=A9?= <j@x.test>\n\nx')).to).toEqual([
      { name: 'José', email: 'j@x.test' },
    ]);
  });

  it("keeps the sender's own U+E000 in a subject and a display name", () => {
    const h = parseHeadersOnly(
      new TextEncoder().encode('Subject: a\u{E000}b\nFrom: "x\u{E000}y" <a@b.c>\n\nx'),
    );
    expect(h.subject).toBe('a\u{E000}b');
    expect(h.from[0]?.name).toBe('x\u{E000}y');
  });

  it('still keeps an invalid-base64 word as written when the sender used U+E000 too', () => {
    const h = parseHeadersOnly(
      new TextEncoder().encode(
        'Subject: \u{E000} =?UTF-8?B?!!!?= \u{E000}\nFrom: "\u{E000} =?UTF-8?B?!!!?=" <a@b.c>\n\nx',
      ),
    );
    expect(h.subject).toBe('\u{E000} =?UTF-8?B?!!!?= \u{E000}');
    expect(h.from[0]?.name).toBe('\u{E000} =?UTF-8?B?!!!?=');
  });

  it('reads a raw 8-bit Latin-1 subject instead of producing U+FFFD', () => {
    const h = parseHeadersOnly(
      latin1('Subject: Caf\xe9 cr\xe8me\nFrom: =?UTF-8?Q?Andr=C3=A9?= <a@b.c>\n\nx'),
    );
    expect(h.subject).toBe('Café crème');
    expect(h.subject).not.toContain('�');
  });

  it('chooses UTF-8 or Latin-1 per line', () => {
    const utf8 = new TextEncoder().encode('Subject: Été\n');
    const l1 = latin1('From: "Jos\xe9" <j@x.org>\n\nx');
    const h = parseHeadersOnly(Uint8Array.from([...utf8, ...l1]));
    expect(h.subject).toBe('Été');
    expect(h.from).toEqual([{ name: 'José', email: 'j@x.org' }]);
  });

  it('parses address lists, references, list-unsubscribe and the date', () => {
    const h = parseHeadersOnly(
      eml(`From: "Doe, Jo" <jo@x.org>
To: a@x.org, B <b@x.org>
Cc: Team: c@x.org, d@x.org;
Bcc: e@x.org
Reply-To: r@x.org
Message-ID: <m1@x.org>
In-Reply-To: <m0@x.org>
References: <a@x.org>
 <m0@x.org>
List-Unsubscribe: <https://x.org/u>,
 <mailto:u@x.org>
List-Unsubscribe-Post: List-Unsubscribe=One-Click
Date: Tue, 1 Dec 2026 10:00:00 +0100

x`),
    );
    expect(h.from).toEqual([{ name: 'Doe, Jo', email: 'jo@x.org' }]);
    expect(h.to.map((a) => a.email)).toEqual(['a@x.org', 'b@x.org']);
    expect(h.cc.map((a) => a.email)).toEqual(['c@x.org', 'd@x.org']);
    expect(h.bcc[0]?.email).toBe('e@x.org');
    expect(h.replyTo[0]?.email).toBe('r@x.org');
    expect(h.messageId).toBe('<m1@x.org>');
    expect(h.inReplyTo).toBe('<m0@x.org>');
    expect(h.references).toBe('<a@x.org> <m0@x.org>');
    expect(h.listUnsubscribe).toBe('<https://x.org/u>, <mailto:u@x.org>');
    expect(h.listUnsubscribePost).toBe('List-Unsubscribe=One-Click');
    expect(h.date).toBe('2026-12-01T09:00:00.000Z');
  });

  it('returns a null date when Date is missing or unparseable', () => {
    expect(parseHeadersOnly(eml('Subject: x\n\ny')).date).toBeNull();
    expect(parseHeadersOnly(eml('Date: not a date\n\ny')).date).toBeNull();
  });

  it('drops malformed addresses without throwing', () => {
    const h = parseHeadersOnly(
      eml(`To: ok@x.org, bad@@x.org, <>, "unterminated <z@x.org, no-at-sign
Subject: still here

x`),
    );
    expect(h.to.map((a) => a.email)).toContain('ok@x.org');
    expect(h.to.map((a) => a.email)).not.toContain('bad@@x.org');
    expect(h.subject).toBe('still here');
  });

  it('stops at the first blank line', () => {
    expect(parseHeadersOnly(eml('Subject: a\n\nSubject: in the body')).subject).toBe('a');
  });
});

describe('bodies', () => {
  it('decodes an ISO-8859-1 body', async () => {
    const m = await parseMessage(
      latin1(`Content-Type: text/plain; charset=ISO-8859-1
Content-Transfer-Encoding: 8bit

Caf\xe9 \xe0 la cr\xe8me`),
    );
    expect(m.text?.trim()).toBe('Café à la crème');
  });

  it('handles nested alternative + related + mixed with an inline cid image', async () => {
    const m = await parseMessage(
      eml(`Subject: nested
Content-Type: multipart/mixed; boundary="M"

--M
Content-Type: multipart/related; boundary="R"

--R
Content-Type: multipart/alternative; boundary="A"

--A
Content-Type: text/plain; charset=utf-8

plain body
--A
Content-Type: text/html; charset=utf-8

<p>html <img src="cid:logo@x"></p>
--A--
--R
Content-Type: image/png; name="logo.png"
Content-Disposition: inline; filename="logo.png"
Content-ID: <logo@x>
Content-Transfer-Encoding: base64

iVBORw0KGgo=
--R--
--M
Content-Type: application/pdf
Content-Disposition: attachment; filename="a.pdf"
Content-Transfer-Encoding: base64

JVBERi0xLjQ=
--M--
`),
    );
    expect(m.text?.trim()).toBe('plain body');
    expect(m.html).toContain('cid:logo@x');
    expect(m.attachments).toEqual([
      {
        partId: '1.2',
        filename: 'logo.png',
        contentType: 'image/png',
        size: 8,
        contentId: 'logo@x',
        disposition: 'inline',
      },
      {
        partId: '2',
        filename: 'a.pdf',
        contentType: 'application/pdf',
        size: 8,
        contentId: null,
        disposition: 'attachment',
      },
    ]);
  });

  it('decodes an RFC 2231 attachment filename', async () => {
    const m = await parseMessage(
      eml(`Content-Type: multipart/mixed; boundary="B"

--B
Content-Type: text/plain

hi
--B
Content-Type: application/octet-stream
Content-Disposition: attachment; filename*0*=utf-8''r%C3%A9sum%C3%A9; filename*1*=%20final.pdf
Content-Transfer-Encoding: base64

AAEC
--B--
`),
    );
    expect(m.attachments[0]?.filename).toBe('résumé final.pdf');
    expect(m.attachments[0]?.partId).toBe('2');
    expect(m.attachments[0]?.size).toBe(3);
  });

  it('extracts an iCal REQUEST with its method', async () => {
    const ics = 'BEGIN:VCALENDAR\nMETHOD:REQUEST\nBEGIN:VEVENT\nUID:1\nEND:VEVENT\nEND:VCALENDAR';
    const m = await parseMessage(
      eml(`Content-Type: multipart/alternative; boundary="C"

--C
Content-Type: text/plain

Invitation
--C
Content-Type: text/calendar; method=REQUEST; charset=utf-8

${ics}
--C--
`),
    );
    expect(m.calendars).toHaveLength(1);
    expect(m.calendars[0]?.method).toBe('REQUEST');
    expect(m.calendars[0]?.partId).toBe('2');
    expect(m.calendars[0]?.content).toContain('BEGIN:VEVENT');
    expect(m.text).toContain('Invitation');
    expect(m.attachments).toEqual([]);
  });

  it('falls back to the VCALENDAR METHOD when the header omits it', async () => {
    const m = await parseMessage(
      eml(`Content-Type: text/calendar

BEGIN:VCALENDAR
METHOD:CANCEL
END:VCALENDAR
`),
    );
    expect(m.calendars[0]?.method).toBe('CANCEL');
  });

  it('parses a message with no Date and no body headers', async () => {
    const m = await parseMessage(eml('Subject: bare\n\nhello'));
    expect(m.headers.date).toBeNull();
    expect(m.text?.trim()).toBe('hello');
    expect(m.html).toBeNull();
  });
});
