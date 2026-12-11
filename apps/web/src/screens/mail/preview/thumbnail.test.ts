import { describe, expect, it } from 'vitest';
import { firstPageThumbnail, textLines } from './thumbnail.ts';

const bytes = (s: string) => new TextEncoder().encode(s).buffer as ArrayBuffer;

describe('textLines', () => {
  it('takes the first non-empty lines and cuts the long ones', () => {
    const lines = textLines(`\n  one \n\n${'x'.repeat(100)}\nthree\nfour\nfive\nsix\nseven\n`);
    expect(lines).toHaveLength(6);
    expect(lines[0]).toBe('one');
    expect(lines[1]?.length).toBe(48);
    expect(lines[1]?.endsWith('…')).toBe(true);
    expect(lines.at(-1)).toBe('six');
  });

  it('drops Markdown marks', () => {
    expect(textLines('# Titre\n\n- **un** item\n> citation', { markdown: true })).toEqual([
      'Titre',
      'un item',
      'citation',
    ]);
  });
});

describe('firstPageThumbnail', () => {
  it('reads the first lines of a text file', async () => {
    expect(await firstPageThumbnail('text', bytes('a\nb\nc'), 176)).toEqual({
      kind: 'text',
      lines: ['a', 'b', 'c'],
    });
  });

  it('reads a CSV and a Markdown file as text', async () => {
    expect(await firstPageThumbnail('csv', bytes('nom;age\nAda;36'), 176)).toEqual({
      kind: 'text',
      lines: ['nom;age', 'Ada;36'],
    });
    expect(await firstPageThumbnail('markdown', bytes('# Hello\ntext'), 176)).toEqual({
      kind: 'text',
      lines: ['Hello', 'text'],
    });
  });

  it('reads a Windows-1252 text file', async () => {
    const latin = new Uint8Array([0x63, 0x61, 0x66, 0xe9]).buffer;
    expect(await firstPageThumbnail('text', latin, 176)).toEqual({ kind: 'text', lines: ['café'] });
  });

  it('gives null for what it cannot show, and never throws', async () => {
    expect(await firstPageThumbnail('text', new ArrayBuffer(0), 176)).toBeNull();
    expect(await firstPageThumbnail('text', bytes('   \n\n'), 176)).toBeNull();
    expect(await firstPageThumbnail('pptx', bytes('x'), 176)).toBeNull();
    expect(await firstPageThumbnail('eml', bytes('x'), 176)).toBeNull();
    expect(await firstPageThumbnail('docx', bytes('not a zip'), 176)).toBeNull();
    const controller = new AbortController();
    controller.abort();
    expect(await firstPageThumbnail('text', bytes('a'), 176, controller.signal)).toBeNull();
  });
});
