import { describe, expect, it } from 'vitest';
import { buildConversationDocument, buildPrintDocument, PRINT_CSS } from './printDocument.ts';

const labels = { from: 'De', to: 'À', cc: 'Cc', date: 'Date', attachments: 'Pièces jointes' };
const header = {
  subject: 'Devis <b>2026</b>',
  from: 'Ana <ana@example.org>',
  to: 'moi@example.org',
  cc: '',
  date: 'jeudi 3 décembre 2026',
  attachments: ['devis.pdf', 'logo.png'],
};

describe('buildPrintDocument', () => {
  const doc = buildPrintDocument(header, labels, { css: 'p{margin:0}', html: '<p>Bonjour</p>' });

  it('is an A4 page with no browser margin, and no script', () => {
    expect(PRINT_CSS).toMatch(/@page\s*{\s*size:\s*A4;\s*margin:\s*0\s*}/);
    expect(doc).toContain("script-src 'none'");
  });

  it('lists the headers and the attachments, escaped, and leaves out an empty Cc', () => {
    expect(doc).toContain('<h1>Devis &#60;b&#62;2026&#60;/b&#62;</h1>');
    expect(doc).toContain('<dt>De</dt><dd>Ana &#60;ana@example.org&#62;</dd>');
    expect(doc).toContain('<dt>Pièces jointes</dt><dd>devis.pdf, logo.png</dd>');
    expect(doc).not.toContain('<dt>Cc</dt>');
  });

  it('puts the body after the headers, inside the repeated margins', () => {
    expect(doc.indexOf('class="head"')).toBeLessThan(doc.indexOf('<p>Bonjour</p>'));
    expect(doc.match(/class="gap"/g)).toHaveLength(2);
  });
});

describe('buildConversationDocument', () => {
  const part = (subject: string, body: string) => ({
    header: { ...header, subject },
    rendered: { css: '', html: `<p>${body}</p>` },
  });
  const doc = buildConversationDocument('Devis', labels, [
    part('Devis', 'premier'),
    part('Re: Devis', 'second'),
  ]);

  it('puts every message under its own headers, in the order given, on one A4 sheet', () => {
    expect(doc.match(/class="head"/g)).toHaveLength(2);
    expect(doc.indexOf('premier')).toBeLessThan(doc.indexOf('Re: Devis'));
    expect(doc.indexOf('Re: Devis')).toBeLessThan(doc.indexOf('second'));
    expect(doc.match(/class="gap"/g)).toHaveLength(2);
    expect(doc).toContain("script-src 'none'");
  });
});
