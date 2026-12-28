import { describe, expect, it } from 'vitest';
import { sanitizeEmail } from './email.ts';

const quiet = { onWarning: () => {} };
// What keeps the memory and the thread is the reduction to text, checked below on any machine. The time only
// catches a reading that grows faster than the body: CI machines are several times slower, under load more.
const LIMIT_MS = process.env.CI ? 20_000 : 4_000;

describe('a body made of markup', () => {
  // 10 MB is the largest part a body is read from. "<b><p>" took over 1.5 GB of memory, the others 3 to 7 seconds.
  it.each(['<b><p>', '<p>', '<li>', '<table>', '<br>', '<nobr>', '<', '<a href="https://a.example">'])(
    '%s for 10 MB is reduced to its text, in time',
    (token) => {
      const start = performance.now();
      const out = sanitizeEmail(`${token.repeat(Math.ceil(10_000_000 / token.length))}<p>the end`, quiet);
      expect(performance.now() - start).toBeLessThan(LIMIT_MS);
      expect(out).toContain('the end');
      expect(out).not.toMatch(/<(?:b|p|li|table|br|nobr|a)\b/);
    },
    60_000,
  );

  it('keeps no script and no style in that text', () => {
    const out = sanitizeEmail(`<style>p{}</style><script>alert(1)</script>${'<p>x'.repeat(200_000)}`, quiet);
    expect(out).not.toMatch(/alert|p\{\}|<p/);
  });

  it('leaves a very long real table as it is', () => {
    const row = `<tr>${'<td>12.50</td>'.repeat(10)}</tr>`;
    const out = sanitizeEmail(`<table><tbody>${row.repeat(5_000)}</tbody></table>`, quiet);
    expect(out.match(/<td>/g)).toHaveLength(50_000);
  }, 60_000);
});
