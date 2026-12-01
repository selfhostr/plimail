// Runs in a worker thread (bcryptPool.ts): bcryptjs is pure JavaScript, so a cost-12 hash takes a quarter of
// a second of CPU. Here it blocks this thread only, not the one that serves requests.
import { parentPort } from 'node:worker_threads';
import bcrypt from 'bcryptjs';

type Job =
  | { id: number; op: 'hash'; password: string; cost: number }
  | { id: number; op: 'compare'; password: string; hash: string };

parentPort?.on('message', (job: Job) => {
  try {
    const value =
      job.op === 'hash'
        ? bcrypt.hashSync(job.password, job.cost)
        : bcrypt.compareSync(job.password, job.hash);
    parentPort?.postMessage({ id: job.id, value });
  } catch (error) {
    parentPort?.postMessage({ id: job.id, error: error instanceof Error ? error.message : String(error) });
  }
});
