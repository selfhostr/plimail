import { describe, expect, it } from 'vitest';
import { declaredCharset, firstParagraphText, readPageMeta } from './pageMeta.ts';

describe('readPageMeta', () => {
  it('reads the title and the first meta of each name, entities decoded', () => {
    const { title, meta } = readPageMeta(`<!doctype html><html><head>
      <TITLE>Zermatt &amp; le &lt;Cervin&gt;</TITLE>
      <meta property="og:title" content="Zermatt &#039;25">
      <meta property="OG:Title" content="second">
      <meta name=description content=court>
      <meta property="og:image" content="">
      <meta content="/i.png" property="og:image"></head>`);
    expect(title).toBe('Zermatt & le <Cervin>');
    expect(Object.fromEntries(meta)).toEqual({
      'og:title': "Zermatt '25",
      description: 'court',
      'og:image': '/i.png',
    });
  });

  it('takes nothing from a script, a style, a comment or a drawing', () => {
    const { title, meta } = readPageMeta(
      `<script>var a = '<meta name="description" content="script"><title>s</title>'</script>
      <style><title>css</title></style><!-- <title>c</title> --><svg><title>icon</title></svg><title>vrai</title>`,
    );
    expect(title).toBe('vrai');
    expect(meta.size).toBe(0);
  });

  it('reads a page cut in the middle of a tag, and one without anything', () => {
    expect(readPageMeta('<title>a</title><meta name="description" content="b').title).toBe('a');
    expect(readPageMeta('')).toEqual({ title: null, meta: new Map() });
  });

  it('stays linear on hostile markup', () => {
    const started = performance.now();
    readPageMeta('<b><i><a>'.repeat(60_000));
    readPageMeta(`<meta ${'x '.repeat(20_000)}`);
    readPageMeta('<title>'.repeat(70_000));
    declaredCharset('<meta '.repeat(80_000));
    expect(performance.now() - started).toBeLessThan(5_000);
  });
});

describe('firstParagraphText', () => {
  it('reads the text of an oEmbed quote, without its markup', () => {
    expect(
      firstParagraphText(
        '<blockquote><p lang="en" dir="ltr">It&#39;s <a href="https://x.com/a">@a</a><br>two <img src=x onerror=alert(1)>&lt;b&gt;</p>&mdash; Ann (@ann) <a href="#">May 5</a></blockquote>',
      ),
    ).toBe("It's @a\ntwo <b>");
    expect(firstParagraphText('no paragraph')).toBe('');
  });
});

describe('declaredCharset', () => {
  it.each([
    ['<meta charset="ISO-8859-1">', 'ISO-8859-1'],
    ['<meta http-equiv="Content-Type" content="text/html; charset=windows-1252">', 'windows-1252'],
    ['<p>charset=x', null],
  ])('%s', (html, charset) => expect(declaredCharset(html)).toBe(charset));
});
