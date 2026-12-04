import { describe, expect, it } from 'vitest';
import { inlineUrl, previewKind } from './AttachmentPreview.tsx';
import { folderNameError } from './Dialogs.tsx';

describe('attachment preview', () => {
  it('previews images and PDFs only', () => {
    expect(previewKind({ type: 'image/png', filename: 'a.png' })).toBe('image');
    expect(previewKind({ type: 'image/jpeg; name=a.jpg', filename: 'a.jpg' })).toBe('image');
    expect(previewKind({ type: 'application/pdf', filename: 'a.pdf' })).toBe('pdf');
    expect(previewKind({ type: 'application/octet-stream', filename: 'r.PDF' })).toBe('pdf');
    // SVG can carry script: it only downloads.
    expect(previewKind({ type: 'image/svg+xml', filename: 'a.svg' })).toBeNull();
    expect(previewKind({ type: 'text/html', filename: 'a.html' })).toBeNull();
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
