import { describe, expect, it } from 'vitest';
import { clearFind, focusMark, markFind } from './findInDoc.ts';

const docOf = (html: string) => new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html');

describe('find in a message', () => {
  it('marks every occurrence, whatever the case, and leaves scripts alone', () => {
    const doc = docOf('<p>Facture <b>facture</b> FACTURE</p><script>var facture = 1</script>');
    const marks = markFind(doc, 'facture');
    expect(marks).toHaveLength(3);
    expect(marks.map((m) => m.textContent)).toEqual(['Facture', 'facture', 'FACTURE']);
    expect(doc.querySelector('script')?.textContent).toBe('var facture = 1');
  });

  it('keeps the document order across elements', () => {
    const doc = docOf('<p>a1 b a2</p><p>a3</p>');
    const order = markFind(doc, 'a').map((m) => m.parentElement?.textContent);
    expect(order).toEqual(['a1 b a2', 'a1 b a2', 'a3']);
  });

  it('gives the text back as it was when cleared', () => {
    const html = '<p>un deux <i>trois</i> deux</p>';
    const doc = docOf(html);
    markFind(doc, 'deux');
    clearFind(doc);
    expect(doc.body.innerHTML).toBe(html);
  });

  it('marks nothing for an empty search and highlights the current one', () => {
    const doc = docOf('<p>oui oui</p>');
    expect(markFind(doc, '')).toEqual([]);
    const marks = markFind(doc, 'oui');
    focusMark(marks, 1);
    expect(marks[0]?.style.background).not.toBe(marks[1]?.style.background);
  });
});
