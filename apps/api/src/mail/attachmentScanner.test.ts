// The scanner around the pure scan: bytes read once per part (cache and in-flight sharing), verdicts kept and
// not bytes, the size cap, and a failed fetch that falls back to the name without hiding the other parts.
import { describe, expect, it } from 'vitest';
import {
  AttachmentScanner,
  MAX_SCAN_BYTES,
  MAX_SCAN_DECLARED,
  MAX_SCAN_PARTS,
  type ScanPart,
} from './attachmentScanner.ts';
import { cleanPdf, windowsProgram, zip } from './scanFixtures.ts';

function logger() {
  const warned: Array<{ fields: Record<string, unknown>; msg: string }> = [];
  const log = { warn: (fields: Record<string, unknown>, msg: string) => void warned.push({ fields, msg }) };
  return { log: log as never, warned };
}

const part = (n: number, filename: string, size = 100): ScanPart => ({
  part: String(n),
  filename,
  size,
  key: `k${n}`,
});

function server(files: Record<string, Uint8Array | Error | null>) {
  const reads: string[] = [];
  const fetch = async (p: string) => {
    reads.push(p);
    const f = files[p];
    if (f instanceof Error) throw f;
    return f ?? null;
  };
  return { fetch, reads };
}

describe('AttachmentScanner', () => {
  it('scans each part in order, by name and bytes', async () => {
    const { fetch } = server({
      '2': cleanPdf(),
      '3': windowsProgram(),
      '4': zip([{ name: 'a.txt', encrypted: true }]),
    });
    const scans = await new AttachmentScanner().scan(
      [part(2, 'a.pdf'), part(3, 'b.pdf'), part(4, 'c.zip')],
      fetch,
      logger().log,
    );
    expect(scans).toEqual([
      { part: '2', verdict: 'ok', reasons: [], scanned: true },
      { part: '3', verdict: 'danger', reasons: ['executableContent'], scanned: true },
      { part: '4', verdict: 'warn', reasons: ['encryptedArchive'], scanned: true },
    ]);
  });

  it('a failed fetch: that part by name, scanned false, a warning, the others scanned', async () => {
    const { fetch } = server({ '2': new Error('connection reset'), '3': cleanPdf(), '4': null });
    const { log, warned } = logger();
    const scans = await new AttachmentScanner().scan(
      [part(2, 'facture.pdf.exe'), part(3, 'a.pdf'), part(4, 'b.pdf')],
      fetch,
      log,
      { messageId: 'm1' },
    );
    expect(scans).toEqual([
      { part: '2', verdict: 'danger', reasons: ['dangerousExtension', 'doubleExtension'], scanned: false },
      { part: '3', verdict: 'ok', reasons: [], scanned: true },
      { part: '4', verdict: 'ok', reasons: [], scanned: false },
    ]);
    expect(warned.map((w) => [w.fields.part, w.fields.messageId])).toEqual([
      ['2', 'm1'],
      ['4', 'm1'],
    ]);
  });

  it('keeps a verdict, not a failure: the next request reads the failed part again', async () => {
    const files: Record<string, Uint8Array | Error> = { '2': new Error('timeout'), '3': cleanPdf() };
    const { fetch, reads } = server(files);
    const scanner = new AttachmentScanner();
    const parts = [part(2, 'a.pdf'), part(3, 'b.pdf')];
    await scanner.scan(parts, fetch, logger().log);
    files['2'] = cleanPdf();
    const again = await scanner.scan(parts, fetch, logger().log);
    expect(again.every((s) => s.scanned)).toBe(true);
    expect(reads.sort()).toEqual(['2', '2', '3']);
    await scanner.scan(parts, fetch, logger().log);
    expect(reads).toHaveLength(3);
  });

  it('two requests at once read each part once', async () => {
    let release = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const reads: string[] = [];
    const fetch = async (p: string) => {
      reads.push(p);
      await gate;
      return cleanPdf();
    };
    const scanner = new AttachmentScanner();
    const parts = [part(2, 'a.pdf'), part(3, 'b.pdf')];
    const first = scanner.scan(parts, fetch, logger().log);
    const second = scanner.scan(parts, fetch, logger().log);
    release();
    expect(await first).toEqual(await second);
    expect(reads.sort()).toEqual(['2', '3']);
  });

  it('does not read a part over the cap, by its stored size or by its bytes', async () => {
    const big = new Uint8Array(MAX_SCAN_BYTES + 1);
    big.set(windowsProgram());
    const { fetch, reads } = server({ '3': big });
    const scans = await new AttachmentScanner().scan(
      [part(2, 'video.mp4', MAX_SCAN_DECLARED + 1), part(3, 'b.pdf', 10)],
      fetch,
      logger().log,
    );
    expect(reads).toEqual(['3']);
    expect(scans.map((s) => s.scanned)).toEqual([false, false]);
  });

  it('reads at most MAX_SCAN_PARTS parts of one message', async () => {
    const { fetch, reads } = server({});
    const parts = Array.from({ length: MAX_SCAN_PARTS + 2 }, (_, i) => part(i, `f${i}.exe`));
    const scans = await new AttachmentScanner().scan(
      parts,
      async (p) => fetch(p).then(() => cleanPdf()),
      logger().log,
    );
    expect(reads).toHaveLength(MAX_SCAN_PARTS);
    expect(scans.at(-1)).toEqual({
      part: String(MAX_SCAN_PARTS + 1),
      verdict: 'danger',
      reasons: ['dangerousExtension'],
      scanned: false,
    });
  });

  it('reads at most `concurrency` parts at once', async () => {
    let now = 0;
    let most = 0;
    const fetch = async () => {
      now++;
      most = Math.max(most, now);
      await new Promise((r) => setTimeout(r, 5));
      now--;
      return cleanPdf();
    };
    const parts = Array.from({ length: 10 }, (_, i) => part(i, `f${i}.pdf`));
    await new AttachmentScanner({ concurrency: 3 }).scan(parts, fetch, logger().log);
    expect(most).toBe(3);
  });

  it('keeps at most maxEntries verdicts, the least recently used out first', async () => {
    const reads: string[] = [];
    const fetch = async (p: string) => {
      reads.push(p);
      return cleanPdf();
    };
    const scanner = new AttachmentScanner({ maxEntries: 2 });
    const log = logger().log;
    await scanner.scan([part(1, 'a.pdf')], fetch, log);
    await scanner.scan([part(2, 'b.pdf')], fetch, log);
    await scanner.scan([part(1, 'a.pdf')], fetch, log); // 1 used again: 2 is now the oldest
    await scanner.scan([part(3, 'c.pdf')], fetch, log);
    expect(scanner.size).toBe(2);
    await scanner.scan([part(1, 'a.pdf'), part(2, 'b.pdf')], fetch, log);
    expect(reads).toEqual(['1', '2', '3', '2']);
  });
});
