import { describe, expect, it } from 'vitest';
import { fileKind } from './attachmentKind.ts';

describe('fileKind', () => {
  it('reads the extension first, since senders label files octet-stream', () => {
    expect(fileKind('Facture.PDF', 'application/octet-stream')).toBe('pdf');
    expect(fileKind('budget.xlsx', 'application/octet-stream')).toBe('sheet');
    expect(fileKind('photos.zip', 'application/zip')).toBe('archive');
    expect(fileKind('slides.pptx', '')).toBe('slides');
    expect(fileKind('invite.ics', 'text/calendar')).toBe('calendar');
    expect(fileKind('marc.vcf', 'application/octet-stream')).toBe('contact');
    expect(fileKind('transfert.eml', 'application/octet-stream')).toBe('mail');
  });

  it('falls back on the type, then on a plain file', () => {
    expect(fileKind('capture', 'image/png')).toBe('image');
    expect(fileKind('memo', 'text/plain')).toBe('text');
    expect(fileKind('carte', 'text/vcard')).toBe('contact');
    expect(fileKind('ForwardedMessage', 'message/rfc822')).toBe('mail');
    expect(fileKind('blob', 'application/x-unknown')).toBe('other');
  });
});
