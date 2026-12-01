// bcrypt off the event loop. bcryptjs works in slices of up to 100 ms on the calling thread, so a burst of
// logins starves every other request (test/load, scenario login). The work goes to a few worker threads
// (bcryptWorker.ts); if a worker cannot be started, it runs on the calling thread as before.
import { existsSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import bcrypt from 'bcryptjs';

type Pending = { resolve: (v: never) => void; reject: (e: Error) => void };
type Slot = { worker: Worker; pending: Map<number, Pending> };

/** One thread stays for the event loop, up to three do the hashing. */
export const BCRYPT_THREADS = Math.max(1, Math.min(3, availableParallelism() - 1));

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
    if (m.error === undefined) p.resolve(m.value as never);
    else p.reject(new Error(m.error));
  });
  const lost = (error: Error) => {
    for (const p of slot.pending.values()) p.reject(error);
    slot.pending.clear();
    // Replace the dead worker at the next call, or give up on threads altogether.
    if (slots) slots = slots.map((s) => (s === slot ? { ...s, worker: null as never } : s));
  };
  slot.worker.on('error', lost);
  slot.worker.on('exit', () => lost(new Error('bcrypt worker exited')));
  return slot;
}

function run<T>(job: object, fallback: () => Promise<T>): Promise<T> {
  const pool = start();
  if (!pool) return fallback();
  // Replace workers that died, then take the one with the fewest jobs in flight.
  const url = workerUrl() as URL;
  for (let i = 0; i < pool.length; i++) if (!pool[i]?.worker) pool[i] = spawn(url);
  const slot = pool.reduce((best, s) => (s.pending.size < best.pending.size ? s : best));
  const id = nextId++;
  return new Promise<T>((resolve, reject) => {
    slot.pending.set(id, { resolve: resolve as (v: never) => void, reject });
    slot.worker.postMessage({ id, ...job });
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
