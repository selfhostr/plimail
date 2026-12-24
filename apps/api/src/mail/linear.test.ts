// What the server reads of a stored body when it is opened, quoted or given to the assistant: linear in its size.

import { visibleText } from '@plimail/imap';
import { describe, expect, it } from 'vitest';
import { apart } from '../ai/mailText.ts';
import { composeHtmlToText } from '../send/html.ts';
import { type BodyRow, needsRepair } from './body.ts';

const SIZE = 400_000;
const LIMIT_MS = 4_000;
const run = (shape: string) => shape.repeat(Math.ceil(SIZE / shape.length));
const timed = (f: () => unknown) => {
  const start = process.cpuUsage();
  f();
  const { user, system } = process.cpuUsage(start);
  return (user + system) / 1000;
};
const row = (html: string) => ({ is_draft: false, body_html: html, attachments: [] }) as unknown as BodyRow;

describe('a stored body', () => {
  it.each([' ', '\t', '\u00a0', '&nbsp;', 'src=', 'src= ', 'a', '&amp;'])(
    'is read in linear time, whatever is repeated: %j',
    (shape) => {
      const x = run(shape);
      for (const html of [`<p>a${x}b</p>`, `<p><img alt="src=${x}x" src="https://a.example/b.png">t</p>`]) {
        expect(timed(() => needsRepair(row(html)))).toBeLessThan(LIMIT_MS);
        expect(timed(() => visibleText(html, 1_000_000))).toBeLessThan(LIMIT_MS);
        expect(timed(() => composeHtmlToText(html))).toBeLessThan(LIMIT_MS);
      }
    },
    60_000,
  );

  it.each(['\r', '\n', '\u2028', '\u2029', '\r\n', ' ', '\u00a0', '-', '- ', ' \u2028', '\u2028-'])(
    'is set apart from the other mails of its thread in linear time: %j',
    (shape) => {
      const x = run(shape).slice(0, 100_000);
      for (const text of [x, `${x}x`, `a${x}`, `----${x}x`])
        expect(timed(() => apart(text))).toBeLessThan(LIMIT_MS);
      expect(apart(`a\n\n \t-----  \r\nb\u2028----\u2029c`)).toBe('a\n\n- - -\r\nb\u2028- - -\u2029c');
    },
    60_000,
  );

  it('still finds an image left on http, and trims line ends', () => {
    for (const src of ['"http://a.example/b.png"', "' http://a.example/b.png'", 'http://a.example/b.png'])
      expect(needsRepair(row(`<p><img width="1" src=${src}></p>`))).toBe(true);
    expect(needsRepair(row('<p><img src="https://a.example/b.png"></p>'))).toBe(false);
    expect(visibleText('<p>a  \t</p><p>b c</p>', 100)).toBe('a\nb c');
    expect(composeHtmlToText('<p>a \u00a0</p><p>b c</p>')).toBe('a\n\nb c');
  });
});
