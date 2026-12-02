import { describe, expect, it } from 'vitest';
import { parseMessage } from './index.ts';

const eml = (s: string) => new TextEncoder().encode(s.replace(/\r?\n/g, '\r\n'));
const PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

const body = async (raw: string) => {
  const p = await parseMessage(eml(raw));
  return { text: p.text?.trim() ?? null, html: p.html?.trim() ?? null, attachments: p.attachments };
};

describe('multipart/alternative', () => {
  it('shows the last version of an alternative nested in another, not both', async () => {
    const b = await body(`Content-Type: multipart/alternative; boundary="o"

--o
Content-Type: text/plain

outer plain
--o
Content-Type: multipart/alternative; boundary="i"

--i
Content-Type: text/plain

inner plain
--i
Content-Type: text/html

<p>inner html</p>
--i--
--o--
`);
    expect(b.text).toBe('inner plain');
    expect(b.html).toBe('<p>inner html</p>');
  });

  it('takes the plain text and the HTML from the last version that has each', async () => {
    const b = await body(`Content-Type: multipart/alternative; boundary="o"

--o
Content-Type: text/plain

outer plain
--o
Content-Type: multipart/alternative; boundary="i"

--i
Content-Type: text/html

<p>inner html</p>
--i
Content-Type: application/x-unknown

???
--i--
--o--
`);
    expect(b.text).toBe('outer plain');
    expect(b.html).toBe('<p>inner html</p>');
  });

  it('shows one of two plain versions, the last', async () => {
    const b = await body(`Content-Type: multipart/alternative; boundary="o"

--o
Content-Type: text/plain

first version
--o
Content-Type: text/plain; format=flowed

second version
--o--
`);
    expect(b.text).toBe('second version');
    expect(b.html).toBeNull();
  });

  it('keeps the images of an HTML version inside a related and the attachments around it', async () => {
    const raw = `Content-Type: multipart/mixed; boundary="m"

--m
Content-Type: multipart/related; boundary="r"

--r
Content-Type: multipart/alternative; boundary="a"

--a
Content-Type: text/plain

old plain
--a
Content-Type: multipart/alternative; boundary="a2"

--a2
Content-Type: text/plain

plain
--a2
Content-Type: text/html

<p>html <img src="cid:logo"></p>
--a2--
--a--
--r
Content-Type: image/png
Content-ID: <logo>
Content-Transfer-Encoding: base64

${PNG}
--r--
--m
Content-Type: application/pdf; name="a.pdf"
Content-Disposition: attachment; filename="a.pdf"

%PDF
--m--
`;
    const b = await body(raw);
    expect(b.text).toBe('plain');
    expect(b.html).toBe('<p>html <img src="cid:logo"></p>');
    expect(b.attachments.map((a) => [a.partId, a.contentType])).toEqual([
      ['1.2', 'image/png'],
      ['2', 'application/pdf'],
    ]);
  });

  it('still joins the body parts of a multipart/mixed', async () => {
    const b = await body(`Content-Type: multipart/mixed; boundary="m"

--m
Content-Type: text/plain

one
--m
Content-Type: text/plain

two
--m--
`);
    expect(b.text).toBe('one\ntwo');
  });

  it('chooses the body of an inline forwarded message on its own', async () => {
    const b = await body(`Content-Type: multipart/mixed; boundary="m"

--m
Content-Type: text/plain

outer
--m
Content-Type: message/rfc822
Content-Disposition: inline

Subject: fwd
Content-Type: multipart/alternative; boundary="o"

--o
Content-Type: text/plain

fwd outer plain
--o
Content-Type: multipart/alternative; boundary="i"

--i
Content-Type: text/plain

fwd inner plain
--i--
--o--
--m--
`);
    expect(b.text).toContain('fwd inner plain');
    expect(b.text).not.toContain('fwd outer plain');
  });
});
