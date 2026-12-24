// The text of a file given to the assistant (specs/api/ai.md#files): a worker thread per file (fileTextWorker.ts),
// ended at a deadline and capped in memory, so a hostile PDF or archive costs at most that.
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import type { FileJob, FileText } from './fileTextWorker.ts';

export type { FileProblem, FileText } from './fileTextWorker.ts';

export const FILE_READ_TIMEOUT_MS = 20_000;
const MEMORY_MB = 384;
/** Files read at once on the instance, and how many may wait. */
const CONCURRENCY = 2;
const MAX_WAITING = 32;
/** Of those, what one person may have waiting: the files of a question, given at once. One is read at a time. */
const MAX_WAITING_EACH = 5;

// Next to the bundle (dist/fileTextWorker.mjs) or next to this file in development (type stripping).
function workerUrl(): URL {
  for (const name of ['./fileTextWorker.mjs', './fileTextWorker.ts']) {
    const url = new URL(name, import.meta.url);
    if (existsSync(fileURLToPath(url))) return url;
  }
  throw new Error('file text worker not found');
}

function run(job: FileJob, timeoutMs: number): Promise<FileText> {
  return new Promise((resolve) => {
    const worker = new Worker(workerUrl(), {
      workerData: 'plimail-file-text',
      resourceLimits: { maxOldGenerationSizeMb: MEMORY_MB },
      // What a PDF library prints about someone's file stays out of the log.
      stdout: true,
      stderr: true,
    });
    const done = (result: FileText) => {
      clearTimeout(timer);
      void worker.terminate();
      resolve(result);
    };
    const timer = setTimeout(() => done({ ok: false, reason: 'too_large' }), timeoutMs);
    worker.on('message', done);
    worker.on('error', (err) =>
      done({
        ok: false,
        reason: (err as { code?: string }).code === 'ERR_WORKER_OUT_OF_MEMORY' ? 'too_large' : 'broken',
      }),
    );
    worker.on('exit', () => done({ ok: false, reason: 'broken' }));
    worker.postMessage(job);
  });
}

/** Whose files are being read: one each, so that nobody's slow files hold every slot. */
const reading = new Set<string>();
const waiting: Array<{ owner: string; go: () => void }> = [];

/** Starts what may start, in the order it came. */
function startNext(): void {
  while (reading.size < CONCURRENCY) {
    const at = waiting.findIndex((w) => !reading.has(w.owner));
    if (at === -1) return;
    const [next] = waiting.splice(at, 1);
    if (!next) return;
    reading.add(next.owner);
    next.go();
  }
}

/** Reads a file of `owner`, whatever it is named. Never throws: a file that cannot be read says why. */
export async function fileText(
  owner: string,
  bytes: Uint8Array,
  maxChars: number,
  timeoutMs = FILE_READ_TIMEOUT_MS,
): Promise<FileText> {
  if (reading.has(owner) || reading.size >= CONCURRENCY) {
    const own = waiting.filter((w) => w.owner === owner).length;
    if (waiting.length >= MAX_WAITING || own >= MAX_WAITING_EACH) return { ok: false, reason: 'busy' };
    await new Promise<void>((go) => waiting.push({ owner, go }));
  } else reading.add(owner);
  try {
    return await run({ bytes, maxChars }, timeoutMs);
  } finally {
    reading.delete(owner);
    startNext();
  }
}
