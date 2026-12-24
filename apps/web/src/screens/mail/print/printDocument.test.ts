import { describe, expect, it } from 'vitest';
import { buildConversationDocument, buildPrintDocument, fillBodies, PRINT_CSS } from './printDocument.ts';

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
  const doc = buildPrintDocument(header, labels);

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

  it('leaves room for the body after the headers, inside the repeated margins', () => {
    expect(doc.indexOf('class="head"')).toBeLessThan(doc.indexOf('class="mail"'));
    expect(doc.match(/class="gap"/g)).toHaveLength(2);
  });
});

describe('buildConversationDocument', () => {
  const doc = buildConversationDocument('Devis', labels, [header, { ...header, subject: 'Re: Devis' }]);

  it('puts every message under its own headers, in the order given, on one A4 sheet', () => {
    expect(doc.match(/class="head"/g)).toHaveLength(2);
    expect(doc.match(/class="mail"/g)).toHaveLength(2);
    expect(doc.indexOf('class="mail"')).toBeLessThan(doc.indexOf('Re: Devis'));
    expect(doc.indexOf('Re: Devis')).toBeLessThan(doc.lastIndexOf('class="mail"'));
    expect(doc.match(/class="gap"/g)).toHaveLength(2);
    expect(doc).toContain("script-src 'none'");
  });
});

describe('fillBodies', () => {
  const sheet = () =>
    new DOMParser().parseFromString(
      buildConversationDocument('Devis', labels, [header, header]),
      'text/html',
    );

  it('gives each body a scope of its own: its rules reach neither the headers nor another mail', () => {
    const doc = sheet();
    const css = '.msg:first-child .mail>*{display:none!important}';
    const roots = fillBodies(doc, [
      { css: 'p{margin:0}', html: '<p>premier</p>' },
      { css, html: '<p>second</p>' },
    ]);
    expect(roots.map((r) => r.querySelector('html > body > p')?.textContent)).toEqual(['premier', 'second']);
    expect(roots[1]?.querySelector('style')?.textContent).toBe(css);
    // Nothing of a mail is in the document's own tree.
    expect([...doc.querySelectorAll('style')].map((el) => el.textContent)).toEqual([PRINT_CSS]);
    expect(doc.body.textContent).not.toContain('second');
  });

  it('keeps what a body draws inside its own box', () => {
    expect(PRINT_CSS).toMatch(/\.mail {[^}]*contain: layout paint style/);
  });

  it('refuses a sheet that has not one place for each body', () => {
    expect(() => fillBodies(sheet(), [{ css: '', html: '' }])).toThrow();
  });
});
