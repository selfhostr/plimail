// Part numbers and file names of attachments on structures the corpus differential found
// (test/corpus): each is what the old backend, reading the same message over IMAP, reported.
import { describe, expect, it } from 'vitest';
import { parseMessage } from './index.ts';

const eml = (s: string) => new TextEncoder().encode(s.replace(/\r?\n/g, '\r\n'));
const PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const PDF = Buffer.from('%PDF-1.4\n%%EOF\n').toString('base64');

const parts = async (raw: string) =>
  (await parseMessage(eml(raw))).attachments.map((a) => [a.partId, a.filename, a.contentType]);

describe('attachment part numbers', () => {
  it('does not take a nested boundary that extends the outer one for an outer delimiter', async () => {
    expect(
      await parts(`Subject: x
Content-Type: multipart/mixed; boundary="b"

--b
Content-Type: multipart/alternative; boundary="b-inner"

--b-inner
Content-Type: text/plain

plain
--b-inner
Content-Type: text/html

<p>html</p>
--b-inner--

--b
Content-Type: image/png; name="dot.png"
Content-Disposition: attachment; filename="dot.png"
Content-ID: <dot@x>
Content-Transfer-Encoding: base64

${PNG}
--b--
`),
    ).toEqual([['2', 'dot.png', 'image/png']]);
  });

  it('pairs a text/plain attachment with its own part, not with the body text', async () => {
    expect(
      await parts(`Subject: x
Content-Type: multipart/mixed; boundary="m"

--m
Content-Type: text/plain

the body
--m
Content-Type: text/plain
Content-Disposition: attachment; filename="notes.txt"

notes
--m--
`),
    ).toEqual([['2', 'notes.txt', 'text/plain']]);
  });

  const forward = (disposition: string) => `Subject: Fwd
Content-Type: multipart/mixed; boundary="fw"

--fw
Content-Type: text/plain

see below
--fw
Content-Type: message/rfc822
Content-Disposition: ${disposition}

From: c@example.test
Subject: inner
Content-Type: multipart/mixed; boundary="in"

--in
Content-Type: text/plain

inner body
--in
Content-Type: application/pdf; name="inner.pdf"
Content-Disposition: attachment; filename="inner.pdf"
Content-Transfer-Encoding: base64

${PDF}
--in--

--fw
Content-Type: application/pdf; name="outer.pdf"
Content-Disposition: attachment; filename="outer.pdf"
Content-Transfer-Encoding: base64

${PDF}
--fw--
`;

  it('numbers the parts of an inline forwarded message under it', async () => {
    expect(await parts(forward('inline'))).toEqual([
      ['2.2', 'inner.pdf', 'application/pdf'],
      ['3', 'outer.pdf', 'application/pdf'],
    ]);
  });

  it('does not hand the parts of an attached message to the attachments after it', async () => {
    expect(await parts(forward('attachment'))).toEqual([
      ['2', null, 'message/rfc822'],
      ['3', 'outer.pdf', 'application/pdf'],
    ]);
  });
});

describe('attachment file names', () => {
  it('drops bidirectional overrides and control characters', async () => {
    const names = await parts(`Subject: x
Content-Type: multipart/mixed; boundary="m"

--m
Content-Type: text/plain

body
--m
Content-Type: application/pdf
Content-Disposition: attachment; filename="invoice‮gpj.exe"
Content-Transfer-Encoding: base64

${PDF}
--m--
`);
    expect(names).toEqual([['2', 'invoicegpj.exe', 'application/pdf']]);
  });
});
