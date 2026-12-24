// The scan in its thread: the same verdict as the plain call, and a deadline that ends it.
import { describe, expect, it } from 'vitest';
import { scanAttachment } from './attachmentScan.ts';
import { scanBytes } from './attachmentScanThread.ts';
import { cleanPdf, concat, pdf, pdfWithObjectStream, zip } from './scanFixtures.ts';

describe('scanBytes', () => {
  it.each([
    ['a.pdf', cleanPdf()],
    ['a.pdf', pdfWithObjectStream('<< /OpenAction 1 0 R >>')],
    ['a.zip', zip([{ name: 'run.exe' }])],
    ['big.zip', zip([{ name: 'a.txt', data: 'a'.repeat(400_000) }, { name: 'run.exe' }])],
  ])('gives the verdict of the scan for %s, and leaves the bytes to the caller', async (name, bytes) => {
    const before = bytes.byteLength;
    expect(await scanBytes(name, bytes)).toEqual(scanAttachment(name, bytes));
    expect(bytes.byteLength).toBe(before);
  });

  it('does not hold the main thread, and ends at the deadline', async () => {
    const slow = pdf('/a'.repeat(12 * 1024 * 1024));
    let turns = 0;
    const timer = setInterval(() => turns++, 5);
    await expect(scanBytes('a.pdf', slow, 40)).rejects.toThrow('too long');
    clearInterval(timer);
    expect(turns).toBeGreaterThan(0);
    // Trailing bytes after the end of the file do not matter to the readers.
    expect((await scanBytes('a.pdf', concat(cleanPdf(), 'x'))).verdict).toBe('ok');
  });
});
