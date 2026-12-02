import { describe, expect, it } from 'vitest';
import { type MboxMessage, readMbox, toBase64 } from './mbox.ts';

async function all(text: string | Uint8Array): Promise<MboxMessage[]> {
  const out: MboxMessage[] = [];
  const part = typeof text === 'string' ? new TextEncoder().encode(text) : text;
  for await (const m of readMbox(new Blob([part as BlobPart]))) out.push(m);
  return out;
}

const two = [
  'From a@x.test Mon Dec  1 10:00:00 2026',
  'Message-ID: <one@x.test>',
  'Subject: Un',
  '',
  'Corps un',
  '',
  'From b@x.test Mon Dec  1 11:00:00 2026',
  'Message-ID: <two@x.test>',
  'Subject: =?UTF-8?Q?Deux?=',
  '',
  'Corps deux',
  '',
].join('\n');

describe('readMbox', () => {
  it('splits messages and reads their Message-ID and subject', async () => {
    const m = await all(two);
    expect(m.map((x) => x.messageId)).toEqual(['one@x.test', 'two@x.test']);
    expect(m[0]?.subject).toBe('Un');
    expect(new TextDecoder().decode(m[0]?.raw)).toBe('Message-ID: <one@x.test>\nSubject: Un\n\nCorps un\n');
  });

  it('does not split on a "From " line inside a body that is not an envelope', async () => {
    const m = await all(`From a@x.test Mon Dec  1 10:00:00 2026\nSubject: s\n\nFrom me to you,\nbye\n`);
    expect(m).toHaveLength(1);
    expect(new TextDecoder().decode(m[0]?.raw)).toContain('From me to you,');
  });

  it('unescapes >From lines (mboxrd)', async () => {
    const m = await all(
      `From a@x.test Mon Dec  1 10:00:00 2026\nSubject: s\n\n>From a@x.test Mon Dec  1 10:00:00 2026\n>>From x\n`,
    );
    expect(m).toHaveLength(1);
    expect(new TextDecoder().decode(m[0]?.raw)).toContain(
      '\nFrom a@x.test Mon Dec  1 10:00:00 2026\n>From x\n',
    );
  });

  it('keeps raw 8-bit bytes untouched', async () => {
    const head = new TextEncoder().encode('From a@x.test Mon Dec  1 10:00:00 2026\nSubject: s\n\n');
    const body = new Uint8Array([0xe9, 0xff, 0x00, 0x80, 10]);
    const bytes = new Uint8Array(head.length + body.length);
    bytes.set(head);
    bytes.set(body, head.length);
    const m = await all(bytes);
    expect(Array.from(m[0]?.raw.subarray(-5) ?? [])).toEqual([0xe9, 0xff, 0x00, 0x80, 10]);
  });

  it('has no Message-ID when the header is missing, and no message in a non-mbox file', async () => {
    expect((await all('From a@x.test Mon Dec  1 10:00:00 2026\nSubject: s\n\nx\n'))[0]?.messageId).toBeNull();
    expect(await all('just some text\nwith lines\n')).toEqual([]);
  });

  it('handles CRLF files and a last line without newline', async () => {
    const m = await all(two.replace(/\n/g, '\r\n').trimEnd());
    expect(m.map((x) => x.messageId)).toEqual(['one@x.test', 'two@x.test']);
  });

  it('crosses slice boundaries without losing or cutting a message', async () => {
    const big = 'x'.repeat(100);
    let text = '';
    for (let i = 0; i < 60_000; i++)
      text += `From a@x.test Mon Dec  1 10:00:00 2026\nMessage-ID: <${i}@x>\n\n${big}\n\n`;
    const m = await all(text);
    expect(m).toHaveLength(60_000);
    expect(m[59_999]?.messageId).toBe('59999@x');
  });
});

describe('toBase64', () => {
  it('encodes bytes', () => {
    expect(toBase64(new Uint8Array([0xe9, 0x41]))).toBe(btoa('\xe9A'));
  });
});
