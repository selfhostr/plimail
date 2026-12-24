// Received mail is read on the server's only thread, before anyone opens it. Whatever a stranger repeats in it, each
// step must stay linear in the size of the mail. A shape that slows one down belongs in SHAPES.
import { describe, expect, it } from 'vitest';
import { stampOf } from '../src/auth/senderAuth.ts';
import { parseHeadersOnly, parseMessage } from '../src/parse/index.ts';
import { readAutocrypt } from '../src/pgp/autocrypt.ts';
import { dropLocalImageRefs, sanitizeEmail } from '../src/sanitize/index.ts';
import { cpuTimed } from './cpuTime.ts';

const SIZE = 400_000;
/** Generous for a loaded machine: a quadratic pass takes minutes at this size. */
const LIMIT_MS = 4_000;
const SHAPES = [
  ' ',
  '\t',
  '(',
  ')',
  '<',
  '>',
  '"',
  "'",
  ',',
  ';',
  ':',
  '.',
  '=',
  '&',
  '&#',
  '[',
  '{',
  '/*',
  '-',
  'a',
  ', ',
  '( ',
  '< ',
  'url(',
  '<b',
  '\u00a0',
];
const run = (shape: string) => shape.repeat(Math.ceil(SIZE / shape.length));

const CONTEXTS: Record<string, (x: string) => string> = {
  text: (x) => `<p>a${x}b</p>`,
  'style url': (x) => `<style>a{background:url(${x}x}</style><p>t</p>`,
  'style import': (x) => `<style>@import url(${x}x}</style><p>t</p>`,
  'inline style': (x) => `<div style="background:url(${x}x">t</div>`,
  src: (x) => `<img src="a${x}b">`,
  'src spaces': (x) => `<img src=${x}http://a.example/b.png alt=x>`,
  alt: (x) => `<img alt="src=${x}x" src="https://a.example/b.png">`,
  srcset: (x) => `<img srcset="a${x}b 1x">`,
  href: (x) => `<a href="a${x}b">t</a>`,
  background: (x) => `<table background="a${x}b"><tr><td>t</td></tr></table>`,
  'open tag': (x) => `<p ${x}`,
  comment: (x) => `<!--${x}`,
};

describe('received HTML', () => {
  it.each(Object.keys(CONTEXTS))(
    'is cleaned in linear time: %s',
    async (name) => {
      for (const shape of SHAPES) {
        const html = (CONTEXTS[name] as (x: string) => string)(run(shape));
        const { value, ms } = await cpuTimed(async () => sanitizeEmail(html, { onWarning: () => {} }));
        expect(ms, `${name} ${JSON.stringify(shape)}`).toBeLessThan(LIMIT_MS);
        const again = await cpuTimed(async () => dropLocalImageRefs(value));
        expect(again.ms, `${name} ${JSON.stringify(shape)}, shown`).toBeLessThan(LIMIT_MS);
      }
    },
    240_000,
  );
});

describe('received headers', () => {
  const latin1 = (s: string) => new Uint8Array(Buffer.from(s, 'latin1'));
  it.each([
    'Received',
    'Date',
    'Subject',
    'From',
    'To',
    'References',
    'Authentication-Results',
    'Content-Type',
    'Autocrypt',
  ])(
    'are read in linear time: %s',
    async (name) => {
      for (const shape of SHAPES) {
        const raw = latin1(
          `${name}: a${run(shape)}b\r\n${name === 'From' ? '' : 'From: a@b.example\r\n'}\r\nhi\r\n`,
        );
        const { ms } = await cpuTimed(async () => {
          parseHeadersOnly(raw);
          stampOf(raw, 'a@b.example');
          readAutocrypt(raw);
          await parseMessage(raw);
        });
        expect(ms, `${name} ${JSON.stringify(shape)}`).toBeLessThan(LIMIT_MS);
      }
    },
    240_000,
  );

  it('reads a base64 part made of blanks in linear time', async () => {
    const raw = latin1(
      `Content-Type: text/plain\r\nContent-Transfer-Encoding: base64\r\n\r\nQUJD${run(' ')}x${run('\t')}x\r\n`,
    );
    expect((await cpuTimed(() => parseMessage(raw))).ms).toBeLessThan(LIMIT_MS);
  });
});
