// The model: multilingual-e5-small (int8 ONNX) run by onnxruntime-web (WebAssembly, so it loads on the Alpine
// image, where onnxruntime-node does not) with the tokenizer of @huggingface/tokenizers. Everything local: the
// weights are files of the image, nothing is fetched. specs/search-semantic.md#model.
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import type { SemanticConfig } from './config.ts';
import type { WorkerInit, WorkerJob, WorkerReply } from './embedderWorker.ts';

export type EmbedKind = 'query' | 'passage';

export interface Embedder {
  readonly dims: number;
  /** One L2 normalised vector per text; a `query` jumps the queue of the `passage` texts. */
  embed(texts: string[], kind: EmbedKind): Promise<Float32Array[]>;
  close(): Promise<void>;
}

/** The model files are not there, or the runtime cannot start: the search stays full-text. */
export class SemanticUnavailable extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'SemanticUnavailable';
  }
}

/** How long the model stays in memory after its last use. */
export const MODEL_IDLE_MS = 10 * 60 * 1000;
/** The same after messages only: nobody waits for the next ones, so the memory goes back sooner. */
export const PASSAGE_IDLE_MS = 60 * 1000;
/** How long the model stays once its last job is done, `lastQueryAt` being the end of the last search (0: none). */
export function idleDelay(now: number, lastQueryAt: number): number {
  return Math.max(PASSAGE_IDLE_MS, lastQueryAt > 0 ? lastQueryAt + MODEL_IDLE_MS - now : 0);
}

export function modelFilesPresent(dir: string): boolean {
  return ['tokenizer.json', 'tokenizer_config.json', 'onnx/model_quantized.onnx'].every((f) =>
    existsSync(`${dir}/${f}`),
  );
}

type Job = {
  texts: string[];
  kind: EmbedKind;
  resolve: (v: Float32Array[]) => void;
  reject: (e: unknown) => void;
};

type Pending = { resolve: (v: Float32Array) => void; reject: (e: Error) => void };

/**
 * The model runs in a worker thread (embedderWorker.ts) that lives only while there is work: after
 * `idleDelay` without a job the thread ends and its memory goes back to the system.
 */
export class OnnxEmbedder implements Embedder {
  readonly dims = 384;
  private worker: Worker | null = null;
  private readonly pending = new Map<number, Pending>();
  private nextId = 0;
  private readonly queue: Job[] = [];
  private running = false;
  private lastQueryAt = 0;
  private idle: NodeJS.Timeout | undefined;

  private readonly cfg: SemanticConfig;

  constructor(cfg: SemanticConfig) {
    this.cfg = cfg;
  }

  private async load(): Promise<void> {
    if (!modelFilesPresent(this.cfg.modelDir)) {
      throw new SemanticUnavailable(`model files not found in ${this.cfg.modelDir}`);
    }
    const url = workerUrl();
    if (!url) throw new SemanticUnavailable('the model worker file is missing');
    let worker: Worker | undefined;
    try {
      const init: WorkerInit = {
        modelDir: this.cfg.modelDir,
        wasmDir: this.cfg.wasmDir ?? bundledWasmDir(),
        maxTokens: this.cfg.maxTokens,
      };
      const w = new Worker(url, { workerData: init });
      worker = w;
      w.unref(); // an idle model must not keep the process alive
      await new Promise<void>((resolve, reject) => {
        w.on('message', (m: WorkerReply) => {
          if ('ready' in m) resolve();
          else if ('fatal' in m) reject(new Error(m.fatal));
          else this.reply(m);
        });
        w.on('error', (err) => {
          reject(err);
          this.lost(w, err);
        });
        w.on('exit', () => {
          reject(new Error('the model worker exited'));
          this.lost(w, new Error('the model worker exited'));
        });
      });
      this.worker = w;
    } catch (err) {
      void worker?.terminate();
      throw new SemanticUnavailable('the model runtime did not start', { cause: err });
    }
  }

  private reply(m: Exclude<WorkerReply, { ready: true } | { fatal: string }>): void {
    const p = this.pending.get(m.id);
    if (!p) return;
    this.pending.delete(m.id);
    if ('vec' in m) p.resolve(m.vec);
    else p.reject(new Error(m.error));
  }

  /** The thread died: the jobs it held fail, and the next job starts a new one. */
  private lost(worker: Worker, err: Error): void {
    if (this.worker === worker) this.worker = null;
    for (const [id, p] of this.pending) {
      this.pending.delete(id);
      p.reject(err);
    }
  }

  embed(texts: string[], kind: EmbedKind): Promise<Float32Array[]> {
    return new Promise((resolve, reject) => {
      const job = { texts, kind, resolve, reject };
      // a query goes before the passages still waiting (not before the text being computed)
      const at = kind === 'query' ? this.queue.findIndex((j) => j.kind === 'passage') : -1;
      if (at >= 0) this.queue.splice(at, 0, job);
      else this.queue.push(job);
      void this.pump();
    });
  }

  private async pump(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      for (let job = this.queue.shift(); job; job = this.queue.shift()) {
        clearTimeout(this.idle);
        try {
          if (!this.worker) await this.load();
          const out: Float32Array[] = [];
          for (const t of job.texts) {
            out.push(await this.one(`${job.kind}: ${t}`));
            // a query waiting behind the rest of this job runs next
            if (job.kind === 'passage' && this.queue[0]?.kind === 'query') await this.drainQueries();
          }
          if (job.kind === 'query') this.lastQueryAt = Date.now();
          job.resolve(out);
        } catch (err) {
          job.reject(err);
        }
      }
    } finally {
      this.running = false;
      this.idle = setTimeout(() => void this.release(), idleDelay(Date.now(), this.lastQueryAt));
      this.idle.unref();
    }
  }

  private async drainQueries(): Promise<void> {
    while (this.queue[0]?.kind === 'query') {
      const q = this.queue.shift()!;
      try {
        this.lastQueryAt = Date.now();
        q.resolve(await Promise.all(q.texts.map((t) => this.one(`query: ${t}`))));
      } catch (err) {
        q.reject(err);
      }
    }
  }

  /** Runs one already prefixed text. */
  private one(text: string): Promise<Float32Array> {
    const worker = this.worker;
    if (!worker) return Promise.reject(new Error('the model is not loaded'));
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      this.pending.set(id, { resolve, reject });
      worker.postMessage({ id, text } satisfies WorkerJob);
    });
  }

  private async release(): Promise<void> {
    if (this.running || this.queue.length > 0) return;
    const worker = this.worker;
    this.worker = null;
    await worker?.terminate().catch(() => undefined);
  }

  async close(): Promise<void> {
    clearTimeout(this.idle);
    await this.release();
  }
}

/** `ort/` next to the bundled server (the image copies the WASM files there), when it exists. */
function bundledWasmDir(): string | undefined {
  const dir = fileURLToPath(new URL('./ort/', import.meta.url));
  return existsSync(dir) ? dir : undefined;
}

// Next to the bundle (dist/embedderWorker.mjs) or next to this file in development (type stripping).
function workerUrl(): URL | null {
  for (const name of ['./embedderWorker.mjs', './embedderWorker.ts']) {
    const url = new URL(name, import.meta.url);
    if (existsSync(fileURLToPath(url))) return url;
  }
  return null;
}
