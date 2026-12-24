// The attachment scan of one message (`mail.getAttachmentScan`): reads each attachment's bytes up to a cap,
// scans them (attachmentScan.ts, in a thread: attachmentScanThread.ts) and keeps the verdicts, never the bytes, in memory. A part that cannot be
// read is scanned by its name alone and says so (`scanned: false`): one bad part never hides the others.
import type { AttachmentScan } from '@plimail/contract';
import type { Logger } from '@plimail/core';
import { type ScanResult, scanAttachment } from './attachmentScan.ts';
import { scanBytes } from './attachmentScanThread.ts';
import type { Attachment } from './body.ts';

/** Largest attachment whose bytes are read, decoded. */
export const MAX_SCAN_BYTES = 25 * 1024 * 1024;
/** The stored size counts encoded bytes (base64: a third more): over this, not worth a fetch. */
export const MAX_SCAN_DECLARED = Math.ceil((MAX_SCAN_BYTES * 4) / 3) + 64 * 1024;
/** Attachments of one message whose bytes are read; the others are scanned by name. */
export const MAX_SCAN_PARTS = 100;
/** Parts being read at once, in the whole process: each one is held whole in memory while it is scanned. */
export const SCAN_CONCURRENCY = 4;
/** Verdicts kept, least recently used out first. */
export const SCAN_CACHE_ENTRIES = 5000;

export type ScanPart = Pick<Attachment, 'part' | 'filename' | 'size'> & {
  /** What names these bytes for good: attachmentKey(row, part). */
  key: string;
};

/** Reads a part's decoded bytes; null when the server did not return it. Throws on a failed fetch. */
export type PartFetch = (part: string) => Promise<Uint8Array | null>;

type Outcome = { result: ScanResult; keep: boolean };

export class AttachmentScanner {
  private readonly cache = new Map<string, ScanResult>();
  private readonly inFlight = new Map<string, Promise<Outcome>>();
  private readonly waiting: Array<() => void> = [];
  private reading = 0;
  private readonly maxEntries: number;
  private readonly concurrency: number;

  constructor(opts: { maxEntries?: number; concurrency?: number } = {}) {
    this.maxEntries = opts.maxEntries ?? SCAN_CACHE_ENTRIES;
    this.concurrency = opts.concurrency ?? SCAN_CONCURRENCY;
  }

  /** One scan per attachment, in the order given. Never throws for a part: it falls back to the name. */
  async scan(
    parts: readonly ScanPart[],
    fetch: PartFetch,
    log: Logger,
    context: Record<string, unknown> = {},
  ): Promise<AttachmentScan[]> {
    return Promise.all(
      parts.map(async (p, i) => {
        if (i >= MAX_SCAN_PARTS) return { part: p.part, ...scanAttachment(p.filename, null) };
        return { part: p.part, ...(await this.one(p, fetch, log, context)) };
      }),
    );
  }

  /** How many verdicts are kept (tests). */
  get size(): number {
    return this.cache.size;
  }

  private async one(p: ScanPart, fetch: PartFetch, log: Logger, context: Record<string, unknown>) {
    const hit = this.cache.get(p.key);
    if (hit) {
      this.cache.delete(p.key);
      this.cache.set(p.key, hit);
      return hit;
    }
    let running = this.inFlight.get(p.key);
    if (!running) {
      running = this.read(p, fetch, log, context).finally(() => this.inFlight.delete(p.key));
      this.inFlight.set(p.key, running);
    }
    const { result, keep } = await running;
    if (keep) this.remember(p.key, result);
    return result;
  }

  private async read(p: ScanPart, fetch: PartFetch, log: Logger, context: Record<string, unknown>) {
    if (p.size > MAX_SCAN_DECLARED) return { result: scanAttachment(p.filename, null), keep: true };
    await this.slot();
    try {
      const bytes = await fetch(p.part);
      if (!bytes) {
        log.warn({ ...context, part: p.part }, 'attachment scan: the server did not return the part');
        return { result: scanAttachment(p.filename, null), keep: false };
      }
      if (bytes.byteLength > MAX_SCAN_BYTES) return { result: scanAttachment(p.filename, null), keep: true };
      try {
        return { result: await scanBytes(p.filename, bytes), keep: true };
      } catch (err) {
        // Kept: the same bytes would take as long at every opening of the message.
        log.warn({ ...context, err, part: p.part }, 'attachment scan: not finished, name checked only');
        return { result: scanAttachment(p.filename, null), keep: true };
      }
    } catch (err) {
      // Not kept: the next request tries the fetch again.
      log.warn({ ...context, err, part: p.part }, 'attachment scan: fetch failed, name checked only');
      return { result: scanAttachment(p.filename, null), keep: false };
    } finally {
      this.release();
    }
  }

  private remember(key: string, result: ScanResult) {
    this.cache.delete(key);
    this.cache.set(key, result);
    while (this.cache.size > this.maxEntries) {
      const oldest = this.cache.keys().next().value as string;
      this.cache.delete(oldest);
    }
  }

  private slot(): Promise<void> {
    if (this.reading < this.concurrency) {
      this.reading++;
      return Promise.resolve();
    }
    return new Promise((resolve) => this.waiting.push(resolve));
  }

  /** Hands the slot to the next reader in line, or frees it. */
  private release() {
    const next = this.waiting.shift();
    if (next) next();
    else this.reading--;
  }
}
