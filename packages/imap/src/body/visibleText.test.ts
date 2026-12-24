import { describe, expect, it } from 'vitest';
import { visibleText } from './visibleText.ts';

const text = (html: string) => visibleText(html, 10_000);

describe('visibleText', () => {
  it('gives a line a block, a dash an item, a space a cell', () => {
    expect(text('<head><title>t</title></head><ul><li>a</li><li>b &lt;c&gt; &#233;</li></ul>')).toBe(
      '- a\n- b <c> é',
    );
    expect(text('<ul><li></li><li><p>a</p></li></ul>b')).toBe('- a\nb');
    expect(text('<p>Bon<b>jour</b> \n Zoe,</p><p>a<br>b<br><br><br>c</p>')).toBe('Bonjour Zoe,\na\nb\n\nc');
    expect(text('<table><tr><td>Total</td><td>12&nbsp;CHF</td></tr><tr><td>x</td></tr></table>')).toBe(
      'Total 12 CHF\nx',
    );
    expect(text('<pre>a\n  b</pre>')).toBe('a\nb');
    expect(text('<!-- c --><script>s</script>x')).toBe('x');
  });

  it.each([
    '<div style="display:none">',
    '<div style="DISPLAY : none !important">',
    '<div hidden>',
    '<div style="visibility:hidden">',
    '<div style="opacity:0">',
    '<div style="opacity:.01">',
    '<div style="font-size:0">',
    '<div style="font-size:1px">',
    '<div style="font:0/0 a">',
    '<div style="max-height:0;overflow:hidden">',
    '<div style="height:0px;width:0px;overflow:hidden">',
    '<div style="position:absolute;left:-9999px">',
    '<div style="text-indent:-9999px">',
    '<div style="color:transparent">',
    '<div style="color:rgba(0, 0, 0, 0)">',
    '<div style="transform:scale(0)">',
    '<style>.x{display:none}</style><div class="a x">',
    '<style>/* */ b, div.x { color: red; display: none }</style><div class="x">',
    '<style>@media screen{#x{display:none}}</style><div id="x">',
  ])('leaves out what the page hides: %s', (open) => {
    expect(text(`${open}<p>secret <b>words</b></p></div><p>seen</p>`)).toBe('seen');
  });

  it.each([
    // The space between the columns of a newsletter is taken out this way.
    ['<div style="font-size:0"><span style="font-size:14px">seen</span></div>', 'seen'],
    ['<div style="visibility:hidden"><p style="visibility:visible">seen</p></div>', 'seen'],
    ['<p style="color:rgb(0,0,0)">seen</p>', 'seen'],
    ['<p style="color:#000">seen</p>', 'seen'],
    ['<p style="font:700 14px/1.4 Arial">seen</p>', 'seen'],
    ['<td style="width:1%;overflow:hidden">seen</td>', 'seen'],
    ['<p style="opacity:0.5;max-height:0">seen</p>', 'seen'],
    ['<style>@media (max-width:600px){.d{display:none}}</style><p class="d">seen</p>', 'seen'],
    ['<style>.d{display:none}</style><p class="d" style="display:block">seen</p>', 'seen'],
  ])('keeps what it shows: %s', (html, seen) => {
    expect(text(html)).toBe(seen);
  });

  it('stops once it has enough', () => {
    const out = visibleText('<p>word</p>'.repeat(100_000), 1_000);
    expect(out.length).toBeGreaterThan(1_000);
    expect(out.length).toBeLessThan(1_100);
  });

  it.each([
    ['spaces', `<p>a${' '.repeat(1_000_000)}b</p>`],
    ['open brackets', '<'.repeat(1_000_000)],
    ['open tags', '<div>'.repeat(300_000)],
    ['style blocks', '<style>.a{color:red}</style><p class="a">'.repeat(30_000)],
    [
      'one long rule',
      `<style>${'.a{display:block}'.repeat(12_000)}</style>${'<p class="a"></p>'.repeat(50_000)}`,
    ],
    ['declarations', `<p style="${'color:red;'.repeat(100_000)}">x</p>`],
    ['an open comment', `<style>${'/*'.repeat(500_000)}</style>`],
    ['a value of spaces', `<p style="transform:scale(${' '.repeat(500_000)}">x</p>`],
  ])('reads in linear time: %s', (_name, html) => {
    const start = process.cpuUsage();
    visibleText(html, 50_000);
    const { user, system } = process.cpuUsage(start);
    expect((user + system) / 1000).toBeLessThan(4_000);
  });
});
