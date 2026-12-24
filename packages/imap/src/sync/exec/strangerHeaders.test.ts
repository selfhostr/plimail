import type { FetchMessageObject } from 'imapflow';
import { describe, expect, it } from 'vitest';
import { rowFromHeaders } from './rows.ts';

// What a stranger can make the server read as soon as a mail arrives, before anybody opens it, on its only thread:
// every header a row is made of, filled with text that opens something and never closes it.
const FIELDS = [
  'From',
  'To',
  'Cc',
  'Reply-To',
  'Sender',
  'Subject',
  'Date',
  'Message-ID',
  'In-Reply-To',
  'References',
  'Received',
  'Authentication-Results',
  'ARC-Authentication-Results',
  'DKIM-Signature',
  'Delivered-To',
  'List-Unsubscribe',
  'List-Unsubscribe-Post',
  'List-Id',
  'Content-Type',
  'X-Spam-Status',
];
const TOKENS = [
  '(',
  ')',
  '<',
  '>',
  '"',
  "'",
  '[',
  '\\',
  '\\"',
  ',',
  ';',
  ':',
  '=',
  '@',
  '. ',
  ' ',
  '\t',
  '=?',
  '=?utf-8?Q?',
  '=?utf-8?B?a?= ',
  '<a@b',
  'a@b,',
  '"a" <',
  'by (',
  'dkim=pass (',
  'https://a.',
];
const SIZE = 256 * 1024;

const row = (headers: string) =>
  rowFromHeaders(
    {
      uid: 1,
      seq: 1,
      flags: new Set(),
      headers: Buffer.from(headers, 'latin1'),
    } as unknown as FetchMessageObject,
    false,
  );

describe('the headers of a stranger', () => {
  it.each(FIELDS)(
    '%s full of openers is read at once',
    (field) => {
      for (const token of TOKENS) {
        const long = token.repeat(Math.ceil(SIZE / token.length));
        const folded = (long.match(/.{1,900}/g) ?? []).join('\r\n ');
        const many = `${field}: ${token.repeat(Math.ceil(900 / token.length))}\r\n`.repeat(280);
        for (const [kind, block] of [
          ['one line', `${field}: ${long}\r\n`],
          ['folded', `${field}: ${folded}\r\n`],
          ['many', many],
        ] as const) {
          const start = performance.now();
          row(`${block}\r\n`);
          const ms = performance.now() - start;
          if (ms > 400) console.log(`${field} ${JSON.stringify(token)} ${kind}: ${Math.round(ms)} ms`);
          // Seconds to minutes before; the limit leaves room for a loaded machine.
          expect(ms, `${JSON.stringify(token)} ${kind}`).toBeLessThan(2_000);
        }
      }
    },
    120_000,
  );
});
