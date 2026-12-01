// bcrypt off the event loop. bcryptjs works in slices of up to 100 ms on the calling thread, so a burst of
// logins starves every other request (test/load, scenario login). The work goes to a few worker threads
// (bcryptWorker.ts); if a worker cannot be started, it runs on the calling thread as before.
import { existsSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import bcrypt from 'bcryptjs';

type Pending = {
  resolve: (v: never) => void;
  reject: (e: Error) => void;
  job: object;
  timer?: NodeJS.Timeout;
};
type Slot = { worker: Worker; pending: Map<number, Pending> };

/** One thread stays for the event loop, up to three do the hashing. */
export const BCRYPT_THREADS = Math.max(1, Math.min(3, availableParallelism() - 1));

/** Jobs waiting or running, over all threads. Past it a new job is refused (see {@link BcryptBusyError}). */
export const BCRYPT_MAX_QUEUE = 100;
/** Longest a job may take from the moment it is sent to a worker; then the worker is replaced. */
export const BCRYPT_TASK_TIMEOUT_MS = 30_000;

const limits = { maxQueue: BCRYPT_MAX_QUEUE, timeoutMs: BCRYPT_TASK_TIMEOUT_MS };

/** Tests only: lower the queue bound or the task timeout. */
export function configureBcryptPool(next: Partial<typeof limits>): void {
  Object.assign(limits, next);
}

/**
 * The pool cannot take the job (queue full) or did not finish it in time. Not a wrong password: the HTTP
 * error handler answers it with 429 and `Retry-After`, and `verifyPassword` lets it through.
 */
export class BcryptBusyError extends Error {
  override name = 'BcryptBusyError';
}

// Next to the bundle (dist/bcryptWorker.mjs) or next to this file in development (type stripping).
function workerUrl(): URL | null {
  for (const name of ['./bcryptWorker.mjs', './bcryptWorker.ts']) {
    const url = new URL(name, import.meta.url);
    if (existsSync(fileURLToPath(url))) return url;
  }
  return null;
}

let slots: Slot[] | null = null;
let broken = false;
let nextId = 0;

function start(): Slot[] | null {
  if (broken) return null;
  if (slots) return slots;
  const url = workerUrl();
  if (!url) {
    broken = true;
    return null;
  }
  try {
    slots = Array.from({ length: BCRYPT_THREADS }, () => spawn(url));
  } catch {
    broken = true;
    slots = null;
  }
  return slots;
}

function spawn(url: URL): Slot {
  const slot: Slot = { worker: new Worker(url), pending: new Map() };
  slot.worker.unref(); // an idle pool must not keep the process alive
  slot.worker.on('message', (m: { id: number; value?: never; error?: string }) => {
    const p = slot.pending.get(m.id);
    if (!p) return;
    slot.pending.delete(m.id);
    clearTimeout(p.timer);
    if (m.error === undefined) p.resolve(m.value as never);
    else p.reject(new Error(m.error));
  });
  const lost = (error: Error) => {
    for (const p of slot.pending.values()) {
      clearTimeout(p.timer);
      p.reject(error);
    }
    slot.pending.clear();
    // Replace the dead worker at the next call, or give up on threads altogether.
    if (slots) slots = slots.map((s) => (s === slot ? { ...s, worker: null as never } : s));
  };
  slot.worker.on('error', lost);
  slot.worker.on('exit', () => lost(new Error('bcrypt worker exited')));
  return slot;
}

/** The worker of `slot` is stuck: drop it and send its other jobs again, to the pool as it is now. */
function retire(slot: Slot, stuckId: number, pool: Slot[]): void {
  const stuck = slot.pending.get(stuckId);
  slot.pending.delete(stuckId);
  const others = [...slot.pending.entries()];
  slot.pending.clear();
  for (const [, p] of others) clearTimeout(p.timer);
  const worker = slot.worker;
  slot.worker = null as never; // `run` spawns a new one at the next call
  void worker?.terminate();
  stuck?.reject(new BcryptBusyError('bcrypt job timed out'));
  for (const [id, p] of others) dispatch(pool, id, p);
}

function dispatch(pool: Slot[], id: number, p: Pending): void {
  // Replace workers that died, then take the one with the fewest jobs in flight.
  const url = workerUrl() as URL;
  for (let i = 0; i < pool.length; i++) if (!pool[i]?.worker) pool[i] = spawn(url);
  const slot = pool.reduce((best, s) => (s.pending.size < best.pending.size ? s : best));
  slot.pending.set(id, p);
  p.timer = setTimeout(() => retire(slot, id, pool), limits.timeoutMs);
  p.timer.unref();
  slot.worker.postMessage({ id, ...p.job });
}

function run<T>(job: object, fallback: () => Promise<T>): Promise<T> {
  const pool = start();
  if (!pool) return fallback();
  const queued = pool.reduce((n, s) => n + (s?.pending.size ?? 0), 0);
  if (queued >= limits.maxQueue) return Promise.reject(new BcryptBusyError('bcrypt queue is full'));
  return new Promise<T>((resolve, reject) => {
    dispatch(pool, nextId++, { resolve: resolve as (v: never) => void, reject, job });
  });
}

export const bcryptHash = (password: string, cost: number): Promise<string> =>
  run({ op: 'hash', password, cost }, () => bcrypt.hash(password, cost));

export const bcryptCompare = (password: string, hash: string): Promise<boolean> =>
  run({ op: 'compare', password, hash }, () => bcrypt.compare(password, hash));

/** Ends the workers (tests). */
export async function closeBcryptPool(): Promise<void> {
  const open = slots;
  slots = null;
  await Promise.all(open?.map((s) => s.worker?.terminate()) ?? []);
}
