// What the sync reads of every new mail, before anyone opens it: linear in what a stranger wrote.
import { describe, expect, it } from 'vitest';
import { snippetFromBody } from './body/snippet.ts';
import { deliveryAddresses } from './readmodel/derive.ts';
import { normalizeSubject, storedNormalizedSubject, threadCandidates } from './readmodel/threading.ts';

const SIZE = 400_000;
const LIMIT_MS = 4_000;
const SHAPES = [
  ' ',
  '\t',
  '(',
  '<',
  '>',
  '"',
  ',',
  ':',
  '=',
  '&',
  '#',
  '[',
  '[image:',
  '{',
  '*',
  '_',
  'a',
  '< ',
  '<a ',
  '<!--',
  '</a',
  're:',
];
const run = (shape: string) => shape.repeat(Math.ceil(SIZE / shape.length));
const timed = (f: () => unknown) => {
  const start = process.cpuUsage();
  f();
  const { user, system } = process.cpuUsage(start);
  return (user + system) / 1000;
};

describe('a new mail', () => {
  it.each(SHAPES)(
    'is listed in linear time, whatever is repeated: %j',
    (shape) => {
      const x = `a${run(shape)}b`;
      const steps: Record<string, () => unknown> = {
        'delivery addresses': () =>
          deliveryAddresses(new Uint8Array(Buffer.from(`Delivered-To: ${x}\r\n\r\n`))),
        subject: () => [normalizeSubject(x), storedNormalizedSubject(x)],
        references: () => threadCandidates({ references: x, inReplyTo: x }),
        'text preview': () => snippetFromBody(x, null),
        'HTML preview': () => snippetFromBody(null, `<p>${x}</p>`),
      };
      for (const [name, step] of Object.entries(steps)) expect(timed(step), name).toBeLessThan(LIMIT_MS);
    },
    120_000,
  );

  it('previews HTML of nothing but open tags at once, and keeps the text of an ordinary one', () => {
    expect(timed(() => snippetFromBody(null, '<b>'.repeat(700_000)))).toBeLessThan(LIMIT_MS);
    expect(snippetFromBody(null, `${'<b>x</b> '.repeat(40)}end`)).toMatch(/^x x x/);
  });

  it('still reads the address at the end of a delivery header', () => {
    const of = (v: string) => deliveryAddresses(new Uint8Array(Buffer.from(`Delivered-To: ${v}\r\n\r\n`)));
    expect(of('Ann <Ann@Example.org>')).toEqual(['ann@example.org']);
    expect(of('<x> <ann@example.org> ')).toEqual(['ann@example.org']);
    expect(of('ann@example.org')).toEqual(['ann@example.org']);
  });
});
