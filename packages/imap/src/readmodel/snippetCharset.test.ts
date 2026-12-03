// The list preview and the reader decode a text part the same way (downloadText): its declared charset
// read as WHATWG does (iso-8859-1 is windows-1252), a cut at the size limit never leaving U+FFFD.
// The fake client returns what imapflow's download gives: the transfer encoding undone, a charset iconv-lite
// knows converted to UTF-8 and reported as utf-8. test/snippetCharset.lab.test.ts runs the same cases
// through the real imapflow on Dovecot.
import { describe, expect, it } from 'vitest';
import { downloadBody } from '../body/download.ts';
import { fakeBodyClient } from '../body/fakeBodyClient.testkit.ts';
import type { StructNode } from '../body/structure.ts';
import { readSnippet } from './snippets.ts';

const plain = (charset: string | undefined): StructNode => ({
  part: '1',
  type: 'text/plain',
  size: 100,
  ...(charset ? { parameters: { charset } } : {}),
});

/** readSnippet and the reader's text for one text/plain part, from what download returns. */
async function both(charset: string | undefined, bytes: Buffer, reported?: string, maxBytes?: number) {
  const opts = reported ? { charsets: { '1': reported } } : {};
  const snippet = await readSnippet(
    fakeBodyClient(plain(charset), { '1': bytes }, opts).client,
    1,
    plain(charset),
    maxBytes,
  );
  const body = await downloadBody(fakeBodyClient(plain(charset), { '1': bytes }, opts).client, 1);
  return { snippet, text: body?.text?.trim() };
}

// iconv-lite reads iso-8859-1 as true Latin-1: 0x92 comes out as the C1 control U+0092.
const asIconvLatin1 = (s: string) => Buffer.from(Buffer.from(s, 'latin1').toString('latin1'), 'utf8');

describe('snippet charset (the reader and the list agree)', () => {
  it('reads 0x92 of an iso-8859-1 part as a right single quote (Outlook)', async () => {
    const r = await both('iso-8859-1', asIconvLatin1('J\x92ai re\xe7u ta \x93note\x94'), 'utf-8');
    expect(r.snippet).toBe('J’ai reçu ta “note”');
    expect(r.text).toBe(r.snippet);
  });

  it('keeps a windows-1252 part imapflow already converted', async () => {
    const r = await both('windows-1252', Buffer.from('J’ai reçu', 'utf8'), 'utf-8');
    expect(r.snippet).toBe('J’ai reçu');
    expect(r.text).toBe(r.snippet);
  });

  it('reads an undeclared or us-ascii part holding windows-1252 bytes as windows-1252', async () => {
    for (const charset of [undefined, 'us-ascii']) {
      const r = await both(charset, Buffer.from('J\x92ai', 'latin1'), charset);
      expect(r.snippet, String(charset)).toBe('J’ai');
      expect(r.text).toBe(r.snippet);
    }
  });

  it('never ends in U+FFFD when the size limit cuts a UTF-8 character', async () => {
    const full = Buffer.from('J’ai été là \u{1f600}', 'utf8');
    for (let cut = 1; cut <= 4; cut++) {
      const r = await both('utf-8', full.subarray(0, full.length - cut), 'utf-8');
      expect(r.snippet, `cut ${cut}`).toBe('J’ai été là');
    }
    const quote = await both('iso-8859-1', Buffer.from('J’', 'utf8').subarray(0, 2), 'utf-8');
    expect(quote.snippet).toBe('J');
  });

  it('leaves no control character in a preview, whatever the part held', async () => {
    const r = await both('utf-8', Buffer.from('a\u0092b\u0001c\u007fd\u009fe', 'utf8'), 'utf-8');
    expect(r.snippet).toBe('abcde');
  });
});
