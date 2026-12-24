// The scan of an attachment's bytes in a worker thread (attachmentScanWorker.ts), ended at a deadline and capped in
// memory. A small file that is not a PDF is scanned here: reading its headers costs less than a thread.
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { type ScanResult, scanAttachment } from './attachmentScan.ts';
import type { ScanJob } from './attachmentScanWorker.ts';
import { isPdf } from './scanFormats.ts';

export const SCAN_TIMEOUT_MS = 10_000;
const MEMORY_MB = 256;
/** Up to this size nothing but a PDF (whose streams are inflated) takes more than a few milliseconds. */
const INLINE_BYTES = 256 * 1024;

// Next to the bundle (dist/attachmentScanWorker.mjs) or next to this file in development (type stripping).
function workerUrl(): URL {
  for (const name of ['./attachmentScanWorker.mjs', './attachmentScanWorker.ts']) {
    const url = new URL(name, import.meta.url);
    if (existsSync(fileURLToPath(url))) return url;
  }
  throw new Error('attachment scan worker not found');
}

/** Rejects when the scan did not end in time or its thread failed. */
export async function scanBytes(
  filename: string,
  bytes: Uint8Array,
  timeoutMs = SCAN_TIMEOUT_MS,
): Promise<ScanResult> {
  if (bytes.byteLength <= INLINE_BYTES && !isPdf(bytes)) return scanAttachment(filename, bytes);
  return new Promise((resolve, reject) => {
    const worker = new Worker(workerUrl(), {
      workerData: 'plimail-attachment-scan',
      resourceLimits: { maxOldGenerationSizeMb: MEMORY_MB },
    });
    const done = (end: () => void) => {
      clearTimeout(timer);
      void worker.terminate();
      end();
    };
    const timer = setTimeout(() => done(() => reject(new Error('attachment scan took too long'))), timeoutMs);
    worker.on('message', (result: ScanResult) => done(() => resolve(result)));
    worker.on('error', (err) => done(() => reject(err)));
    worker.on('exit', () => done(() => reject(new Error('attachment scan worker exited'))));
    // A copy: the bytes may be a view of a larger buffer, and the caller's stay usable.
    const copy = new Uint8Array(bytes);
    worker.postMessage({ filename, bytes: copy } satisfies ScanJob, [copy.buffer]);
  });
}
