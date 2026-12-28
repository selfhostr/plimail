import { describe, expect, it } from 'vitest';
import { visibleText } from './visibleText.ts';

const text = (html: string) => visibleText(html, 10_000);

/** `size` characters of elements with twenty classes, each class with ten rules. */
function manyRules(sheet: (css: string) => string, size: number, shuffled = false): string {
  const names = Array.from({ length: 20 }, (_, i) => `c${i}`);
  const css = names
    .flatMap((n) =>
      Array.from(
        { length: 10 },
        (_, i) => `.${n}${i % 2 ? ` .${n}` : ''}{color:red;top:${i}px;left:${i}px;opacity:.${i + 2}}`,
      ),
    )
    .join('');
  const one = (k: number) => {
    const from = shuffled ? k % 20 : 0;
    return `<p class="${[...names.slice(from), ...names.slice(0, from)].join(' ')}"></p>`;
  };
  const head = `<style>${sheet(css)}</style>`;
  return (
    head + Array.from({ length: Math.floor((size - head.length) / one(0).length) }, (_, k) => one(k)).join('')
  );
}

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
    '<div style="margin-left:-9999px">',
    '<div style="margin:0 0 0 -9999px">',
    '<div style="margin-top:9000px">',
    '<div style="position:absolute;left:9999px">',
    '<div style="position:absolute;top:-9999px">',
    '<div style="position:fixed;bottom:-900px">',
    '<div style="text-indent:9999px">',
    '<div style="transform:translateX(-9999px)">',
    '<div style="transform:translate(0, 9999px)">',
    '<div style="transform:rotate(1deg) scale(1, 0)">',
    '<div style="filter:opacity(0)">',
    '<div style="filter:blur(0) opacity(0%)">',
    '<div style="content-visibility:hidden">',
    '<div style="position:absolute;clip:rect(0 0 0 0)">',
    '<div style="position:absolute;clip:rect(1px, 1px, 1px, 1px)">',
    '<div style="clip-path:inset(50%)">',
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

  it.each([
    ['a size in words', '<div style="font-size:0"><p style="font-size:small">seen</p></div>'],
    ['a size to compute', '<div style="font-size:0"><p style="font-size:calc(10px + 1vw)">seen</p></div>'],
    ['a size of old', '<div style="font-size:0"><font size="2">seen</font></div>'],
    ['a shorthand in words', '<div style="font-size:0"><p style="font:small/1.4 Arial">seen</p></div>'],
    [
      'the size of an ancestor rule',
      '<style>.r{font-size:0} .r .c{font-size:14px}</style><div class="r"><p class="c">seen</p></div>',
    ],
    ['a rule of two names', '<style>.a{display:none}.a.on{display:block}</style><p class="a on">seen</p>'],
    [
      'a rule with its tag',
      '<style>.a{display:none}table td.a{display:table-cell}</style><table><tr><td class="a">seen</td></tr></table>',
    ],
    [
      'a rule for wide screens',
      '<style>.a{display:none}@media (min-width:600px){.a{display:block}}</style><p class="a">seen</p>',
    ],
    [
      'a gradient text',
      '<p style="background:linear-gradient(red,blue);-webkit-background-clip:text;color:transparent">seen</p>',
    ],
    [
      'a gradient text, in short',
      '<p style="background:linear-gradient(red,blue) text;color:transparent"><b>seen</b></p>',
    ],
    ['a clip that shows', '<p style="position:absolute;clip:rect(0, 200px, 50px, 0)">seen</p>'],
    [
      'a cell, whose height is a minimum',
      '<table><tr><td style="height:1px;overflow:hidden">seen</td></tr></table>',
    ],
    [
      'a row, whose height is one too',
      '<table><tr style="height:0;overflow:hidden"><td>seen</td></tr></table>',
    ],
    ['a clip that does nothing', '<p style="clip:rect(0 0 0 0)">seen</p>'],
    ['a centred box', '<p style="position:absolute;left:50%;transform:translate(-50%, -50%)">seen</p>'],
    ['small margins', '<p style="margin:-20px auto 0">seen</p>'],
  ])('sees a text in doubt: %s', (_name, html) => {
    expect(text(html)).toBe('seen');
  });

  it('still hides by a rule of one name what no other rule may show', () => {
    expect(
      text('<style>.a{display:none}.b .c{display:block}.a.on{color:red}</style><p class="a">x</p>y'),
    ).toBe('y');
    expect(text('<style>.a{display:none}@media print{.a{display:block}}</style><p class="a">x</p>y')).toBe(
      'y',
    );
  });

  it('writes the words that describe the images', () => {
    expect(
      text(
        '<a href="https://a.example/s"><img src="1.png" alt="Soldes  -50 %\n[jusqu’à dimanche]"></a><p>Se désabonner</p>',
      ),
    ).toBe('[image: Soldes -50 % jusqu’à dimanche ] (https://a.example/s)\nSe désabonner'.replace(' ]', ']'));
    // Nothing for a dot, for one that is hidden, nor for one without words.
    expect(
      text(
        '<img width="1" height="1" alt="t"><img style="display:none" alt="h"><img alt=""><img src="x">seen',
      ),
    ).toBe('seen');
    // A gap taken out between images hides no image.
    expect(text('<td style="font-size:0"><img alt="Logo"></td>')).toBe('[image: Logo]');
    expect(text(`<img alt="${'a '.repeat(5_000)}">`).length).toBeLessThan(220);
    expect(text('<img alt="x">'.repeat(500)).match(/image/g)).toHaveLength(60);
  });

  it('writes where a link leads, once, when its text does not say it', () => {
    const teams = `https://teams.microsoft.com/l/meetup-join/${'19%3ameeting_'.repeat(20)}`;
    expect(text(`<p><a href="${teams}">Rejoindre la réunion</a> à 14 h</p>`)).toBe(
      `Rejoindre la réunion (${teams}) à 14 h`,
    );
    expect(text('<a href="https://a.example/">https://a.example</a> <a href="mailto:a@b.ch">a</a>')).toBe(
      'https://a.example a',
    );
    // What is written and where it leads are two things.
    expect(text('<a href="https://evil.example/x">www.bank.example</a>')).toBe(
      'www.bank.example (https://evil.example/x)',
    );
    expect(text('<a href="https://a.example/x">un</a> <a href="https://a.example/x">deux</a>')).toBe(
      'un (https://a.example/x) deux',
    );
    expect(text(`<a href="https://track.example/${'x'.repeat(900)}">Lire</a>`)).toBe(
      'Lire (https://track.example/…)',
    );
    expect(text('<a href="https://a.example/x"></a><a href="javascript:x">b</a>')).toBe('b');
  });

  it('leaves the room to the text, however many the links', () => {
    const links = Array.from(
      { length: 200 },
      (_, i) => `<p><a href="https://t.example/${'x'.repeat(300)}${i}">l${i}</a></p>`,
    );
    const out = visibleText(links.join(''), 50_000);
    expect(out).toContain('l199');
    expect(out.length).toBeLessThan(8_000);
  });

  it('stops once it has enough', () => {
    const out = visibleText('<p>word</p>'.repeat(100_000), 1_000);
    expect(out.length).toBeGreaterThan(1_000);
    expect(out.length).toBeLessThan(1_100);
  });

  it('applies no more rules once they have cost enough, and shows the text', () => {
    const rules = Array.from({ length: 10 }, (_, i) => `.x.y${i}{color:red;top:${i}px}`).join('');
    // A clock that stands still: what is held here is the budget of work, not the one of time.
    const still = () => 0;
    const css = `<style>.h{display:none}${rules}</style>`;
    const p = `<p class="h x ${Array.from({ length: 10 }, (_, i) => `y${i}`).join(' ')}">h</p>`;
    expect(visibleText(`${css}${p.repeat(100)}<p>seen</p>`, 1_000_000, still)).toBe('seen');
    const long = visibleText(`${css}${p.repeat(20_000)}<p>seen</p>`, 1_000_000, still);
    expect(long).toMatch(/^h\n/);
    expect(long).toMatch(/seen$/);
    // What an element says of itself still counts: reading it does not multiply.
    expect(visibleText(`${css}${p.repeat(20_000)}<p style="display:none">x</p>y`, 1_000_000, still)).toMatch(
      /h\ny$/,
    );
  });

  it('goes on without the styles after a while, then stops, and says so', () => {
    const html = `<style>.h{display:none}</style>${'<p class="h">h</p><p style="opacity:0">o</p>'.repeat(5_000)}<p>end</p>`;
    let calls = 0;
    const lateBy = (late: number) => {
      calls = 0;
      return () => (++calls > 5 ? late : 0);
    };
    expect(visibleText(html, 1_000_000, lateBy(0))).toBe('end');
    const plain = visibleText(html, 1_000_000, lateBy(350));
    expect(plain).toMatch(/^h\no\n/);
    expect(plain).toMatch(/end$/);
    const cut = visibleText(`<p>first</p>${html}`, 1_000_000, lateBy(500));
    expect(cut).toMatch(/^first[\s\S]*\[\.\.\.\]$/);
    expect(cut).not.toContain('end');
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
    [
      'rules in doubt',
      `<style>${'.a .b{display:block}.b.c{font-size:1px}'.repeat(5_000)}</style>${'<p class="a b c">x</p>'.repeat(40_000)}`,
    ],
    ['nested conditions', `<style>${'@media (a){'.repeat(18_000)}</style>x`],
    ['closing braces', `<style>${'}'.repeat(200_000)}a{color:red}</style>x`],
    ['many classes with many rules', manyRules((css) => `@media (a){${css}}`, 2_000_000)],
    ['the same without a condition', manyRules((css) => css, 2_000_000)],
    ['the same, the classes in another order each time', manyRules((css) => css, 2_000_000, true)],
    ['a huge style of one element', `<p style="${'top:1px;'.repeat(250_000)}">x</p>`],
    ['huge styles', `<p style="${'top:1px;'.repeat(1_200)}"></p>`.repeat(200)],
    ['a small style on each element', '<p style="top:1px"></p>'.repeat(80_000)],
    [
      'functions on each element',
      '<p style="transform:a(1) b(2) c(3);filter:a(1);clip:rect(a)"></p>'.repeat(28_000),
    ],
    [
      'thousands of rules for a class',
      `<style>${'.a{top:1px}'.repeat(18_000)}${'.a .a{left:1px}'.repeat(9_000)}</style>${'<p class="a"></p>'.repeat(90_000)}`,
    ],
    ['thousands of sheets', '<style>.a{top:1px}.a .b{left:1px}</style><p class="a b"></p>'.repeat(30_000)],
    [
      'huge class attributes',
      `<style>.a{top:1px}</style>${`<p class="${'a '.repeat(50_000)}"></p>`.repeat(19)}`,
    ],
    [
      'long selectors',
      `<style>${`${'.a,'.repeat(600)}.b{top:1px}`.repeat(100)}</style>${'<p class="a b"></p>'.repeat(80_000)}`,
    ],
    ['entities in a hidden text', `<div style="display:none">${'&amp;x'.repeat(330_000)}</div>`],
    [
      'links that say their address',
      `${Array.from({ length: 900 }, (_, i) => `<a href="https://a.example/${i}">`).join('')}${Array.from({ length: 900 }, (_, i) => `a.example/${i}&amp;`).join('')}`,
    ],
    ['links in links', '<a href="https://a.example/x">y'.repeat(60_000)],
    ['an address of spaces', `<a href="https://a.example/${' '.repeat(1_000_000)}">y</a>`],
    ['a description of spaces', `<img alt="a${' '.repeat(1_000_000)}b">`],
    ['functions', `<p style="transform:${'a('.repeat(200_000)}">x</p>`],
    ['declarations', `<p style="${'color:red;'.repeat(100_000)}">x</p>`],
    ['an open comment', `<style>${'/*'.repeat(500_000)}</style>`],
    ['a value of spaces', `<p style="transform:scale(${' '.repeat(500_000)}">x</p>`],
  ])('reads in linear time: %s', (_name, html) => {
    const start = process.cpuUsage();
    visibleText(html, 50_000);
    const { user, system } = process.cpuUsage(start);
    expect((user + system) / 1000).toBeLessThan(1_500);
  });
});
