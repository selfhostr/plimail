import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { FileIcon, fileLabel } from './FileIcon.tsx';

function icon(filename: string, type = '') {
  const { container } = render(<FileIcon filename={filename} type={type} />);
  const svg = container.querySelector('svg');
  if (!svg) throw new Error('no icon');
  return svg;
}

describe('FileIcon', () => {
  it('draws one family per kind of file, its extension on the band', () => {
    const cases: [string, string, string][] = [
      ['Offre_76032.pdf', 'pdf', 'PDF'],
      ['Charte IA.docx', 'doc', 'DOCX'],
      ['lettre.odt', 'doc', 'ODT'],
      ['budget.xlsx', 'sheet', 'XLSX'],
      ['export.csv', 'sheet', 'CSV'],
      ['revue.pptx', 'slides', 'PPTX'],
      ['photo.jpg', 'image', 'JPG'],
      ['photos.7z', 'archive', '7Z'],
      ['notes.txt', 'text', 'TXT'],
      ['voix.m4a', 'audio', 'M4A'],
      ['visite.mov', 'video', 'MOV'],
      ['script.py', 'code', 'PY'],
      ['invite.ics', 'calendar', 'ICS'],
      ['marc.vcf', 'contact', 'VCF'],
      ['transfert.eml', 'mail', 'EML'],
      ['donnees.bin', 'other', 'BIN'],
    ];
    for (const [name, kind, label] of cases) {
      const svg = icon(name);
      expect(svg.getAttribute('data-kind'), name).toBe(kind);
      expect(svg.querySelector('text')?.textContent, name).toBe(label);
    }
  });

  it("says the family's letters when the name has no short extension", () => {
    expect(fileLabel('Rapport.pages', 'doc')).toBe('DOC');
    expect(fileLabel('scan', 'image')).toBe('IMG');
    expect(icon('scan', 'image/png').querySelector('text')?.textContent).toBe('IMG');
  });

  it('leaves the band off a file of no known kind and no extension', () => {
    expect(icon('README', 'application/x-unknown').querySelector('text')).toBeNull();
  });

  it('is hidden from screen readers: the file name says it', () => {
    expect(icon('a.pdf').getAttribute('aria-hidden')).toBe('true');
  });

  it('keeps the page proportions at any size', () => {
    const { container } = render(<FileIcon filename="a.pdf" type="" size={48} />);
    expect(container.querySelector('svg')?.getAttribute('width')).toBe('40');
  });
});
