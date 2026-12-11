// The server's attachment scan joined with the name-based risk: which files ask before they download.
import { describe, expect, it } from 'vitest';
import { attachmentRisk } from './attachments.ts';
import { type AttachmentScan, scanLevel, scansByPart } from './scan.ts';

const scan = (
  verdict: AttachmentScan['verdict'],
  reasons: AttachmentScan['reasons'] = [],
): AttachmentScan => ({
  part: '2',
  verdict,
  reasons,
  scanned: true,
});

describe('scanLevel', () => {
  it('maps danger to block, warn to warn, ok and no scan to nothing', () => {
    expect(scanLevel(scan('danger'))).toBe('block');
    expect(scanLevel(scan('warn'))).toBe('warn');
    expect(scanLevel(scan('ok'))).toBeNull();
    expect(scanLevel(undefined)).toBeNull();
  });
});

describe('scansByPart', () => {
  it('finds each scan by its part, and copes with no answer', () => {
    const map = scansByPart([{ ...scan('ok'), part: '3' }, scan('warn')]);
    expect(map.get('2')?.verdict).toBe('warn');
    expect(map.get('3')?.verdict).toBe('ok');
    expect(scansByPart(undefined).size).toBe(0);
  });
});

describe('attachmentRisk with a scan', () => {
  it('keeps the old signature: no scan, the name decides', () => {
    expect(attachmentRisk({ filename: 'rapport.pdf' })).toBeNull();
    expect(attachmentRisk({ filename: 'setup.exe', risk: 'block' })).toEqual({ level: 'block', ext: 'EXE' });
  });

  it('a danger verdict asks, with its reasons, for a name that looks harmless', () => {
    expect(
      attachmentRisk({ filename: 'acte.pdf', risk: null }, scan('danger', ['executableContent'])),
    ).toEqual({
      level: 'block',
      ext: 'PDF',
      reasons: ['executableContent'],
    });
  });

  it('a warn verdict asks nothing by itself', () => {
    expect(attachmentRisk({ filename: 'pieces.zip' }, scan('warn', ['encryptedArchive']))).toBeNull();
    expect(attachmentRisk({ filename: 'plan.png' }, scan('ok'))).toBeNull();
  });

  it('never lowers what the name says, and raises a warn name to block on danger', () => {
    expect(attachmentRisk({ filename: 'setup.exe', risk: 'block' }, scan('ok'))?.level).toBe('block');
    expect(attachmentRisk({ filename: 'releve.docm', risk: 'warn' }, scan('warn', ['macros']))).toEqual({
      level: 'warn',
      ext: 'DOCM',
    });
    expect(
      attachmentRisk({ filename: 'releve.docm', risk: 'warn' }, scan('danger', ['archiveExecutable'])),
    ).toEqual({
      level: 'block',
      ext: 'DOCM',
    });
  });
});
