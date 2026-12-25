import { describe, expect, it } from 'vitest';
import { inlineUrl, previewKind } from './AttachmentPreview.tsx';
import { folderNameError } from './folderName.ts';

describe('attachment preview', () => {
  it('previews images and PDFs', () => {
    expect(previewKind({ type: 'image/png', filename: 'a.png' })).toBe('image');
    expect(previewKind({ type: 'image/jpeg; name=a.jpg', filename: 'a.jpg' })).toBe('image');
    expect(previewKind({ type: 'application/pdf', filename: 'a.pdf' })).toBe('pdf');
    expect(previewKind({ type: 'application/octet-stream', filename: 'r.PDF' })).toBe('pdf');
  });

  it('previews documents, spreadsheets, slides, text and mails, by extension first', () => {
    const octet = 'application/octet-stream';
    expect(previewKind({ type: octet, filename: 'a.docx' })).toBe('docx');
    expect(previewKind({ type: octet, filename: 'a.XLSX' })).toBe('sheet');
    expect(previewKind({ type: octet, filename: 'a.xls' })).toBe('sheet');
    expect(previewKind({ type: octet, filename: 'a.csv' })).toBe('csv');
    expect(previewKind({ type: octet, filename: 'a.pptx' })).toBe('pptx');
    expect(previewKind({ type: octet, filename: 'a.txt' })).toBe('text');
    expect(previewKind({ type: octet, filename: 'a.md' })).toBe('markdown');
    expect(previewKind({ type: octet, filename: 'a.eml' })).toBe('eml');
    // The extension wins over a declared type, and a double extension reads as its last one.
    expect(previewKind({ type: 'text/plain', filename: 'a.pdf' })).toBe('pdf');
    expect(previewKind({ type: 'application/pdf', filename: 'a.pdf.docx' })).toBe('docx');
  });

  it('falls back to the declared type when the name has no known extension', () => {
    expect(previewKind({ type: 'text/csv; charset=utf-8', filename: 'export' })).toBe('csv');
    expect(previewKind({ type: 'text/plain', filename: 'README' })).toBe('text');
    expect(previewKind({ type: 'message/rfc822', filename: 'forwarded' })).toBe('eml');
    expect(
      previewKind({
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        filename: 'tableau',
      }),
    ).toBe('sheet');
    expect(previewKind({ type: 'application/octet-stream', filename: 'blob' })).toBeNull();
  });

  it('never previews what can carry script or macros', () => {
    // SVG and HTML can carry script: they only download, whatever type they declare.
    expect(previewKind({ type: 'image/svg+xml', filename: 'a.svg' })).toBeNull();
    expect(previewKind({ type: 'image/png', filename: 'a.svg' })).toBeNull();
    expect(previewKind({ type: 'text/html', filename: 'a.html' })).toBeNull();
    expect(previewKind({ type: 'text/plain', filename: 'a.htm' })).toBeNull();
    expect(
      previewKind({ type: 'application/vnd.ms-excel.sheet.macroEnabled.12', filename: 'a.xlsm' }),
    ).toBeNull();
    expect(previewKind({ type: 'text/xml', filename: 'a.xml' })).toBeNull();
  });

  it('asks for the PDF inline', () => {
    expect(inlineUrl('m', '2')).toBe('/api/mail/messages/m/attachments/2?inline=1');
  });
});

describe('folder names', () => {
  it('takes what the server takes', () => {
    expect(folderNameError('Factures')).toBeNull();
    expect(folderNameError('Projets/2027')).toBeNull();
    expect(folderNameError('   ')).toBe('Donnez un nom au dossier.');
    expect(folderNameError('a'.repeat(256))).toBe('Le nom ne doit pas dépasser 255 caractères.');
    expect(folderNameError('a\tb')).toBe('Le nom contient un caractère invisible.');
  });
});

describe('remote images setting', () => {
  it('reads the new key first, then the old one', async () => {
    const { remoteImagesMode } = await import('./queries.ts');
    expect(remoteImagesMode({ remoteImages: 'never', blockRemoteImages: false })).toBe('never');
    expect(remoteImagesMode({ remoteImages: 'always' })).toBe('always');
    expect(remoteImagesMode({ blockRemoteImages: false })).toBe('always');
    expect(remoteImagesMode({ blockRemoteImages: true })).toBe('ask');
    expect(remoteImagesMode(undefined)).toBe('ask');
  });
});
