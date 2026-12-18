// The model: multilingual-e5-small (int8 ONNX) run by onnxruntime-web (WebAssembly, so it loads on the Alpine
// image, where onnxruntime-node does not) with the tokenizer of @huggingface/tokenizers. Everything local: the
// weights are files of the image, nothing is fetched. specs/search-semantic.md#model.
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { SemanticConfig } from './config.ts';
import { normalize } from './vector.ts';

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

// biome-ignore lint/suspicious/noExplicitAny: the runtime is imported on demand and typed where it is used
type Ort = any;

export class OnnxEmbedder implements Embedder {
  readonly dims = 384;
  private session: {
    run(feeds: object): Promise<Record<string, { data: Float32Array; dims: number[] }>>;
    release(): Promise<void>;
  } | null = null;
  private ort!: Ort;
  private tokenizer!: { encode(text: string): { ids: number[] } };
  private readonly queue: Job[] = [];
  private running = false;
  private idle: NodeJS.Timeout | undefined;

  private readonly cfg: SemanticConfig;

  constructor(cfg: SemanticConfig) {
    this.cfg = cfg;
  }

  private async load(): Promise<void> {
    if (!modelFilesPresent(this.cfg.modelDir)) {
      throw new SemanticUnavailable(`model files not found in ${this.cfg.modelDir}`);
    }
    try {
      this.ort ??= await import('onnxruntime-web');
      const { Tokenizer } = await import('@huggingface/tokenizers');
      const dir = this.cfg.modelDir;
      const read = (f: string) => JSON.parse(readFileSync(`${dir}/${f}`, 'utf8'));
      this.tokenizer ??= new Tokenizer(read('tokenizer.json'), read('tokenizer_config.json'));
      const env = this.ort.env.wasm;
      env.numThreads = this.cfg.threads;
      env.proxy = false;
      const wasmDir = this.cfg.wasmDir ?? bundledWasmDir();
      if (wasmDir) env.wasmPaths = wasmDir;
      this.session = await this.ort.InferenceSession.create(
        readFileSync(`${dir}/onnx/model_quantized.onnx`),
        {
          executionProviders: ['wasm'],
          graphOptimizationLevel: 'all',
        },
      );
    } catch (err) {
      throw new SemanticUnavailable('the model runtime did not start', { cause: err });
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
          if (!this.session) await this.load();
          const out: Float32Array[] = [];
          for (const t of job.texts) {
            out.push(await this.one(`${job.kind}: ${t}`));
            // a query waiting behind the rest of this job runs next
            if (job.kind === 'passage' && this.queue[0]?.kind === 'query') await this.drainQueries();
          }
          job.resolve(out);
        } catch (err) {
          job.reject(err);
        }
      }
    } finally {
      this.running = false;
      this.idle = setTimeout(() => void this.release(), MODEL_IDLE_MS);
      this.idle.unref();
    }
  }

  private async drainQueries(): Promise<void> {
    while (this.queue[0]?.kind === 'query') {
      const q = this.queue.shift()!;
      try {
        q.resolve(await Promise.all(q.texts.map((t) => this.one(`query: ${t}`))));
      } catch (err) {
        q.reject(err);
      }
    }
  }

  /** Runs one already prefixed text. */
  private async one(text: string): Promise<Float32Array> {
    const enc = this.tokenizer.encode(text);
    let ids = enc.ids;
    if (ids.length > this.cfg.maxTokens)
      ids = [...ids.slice(0, this.cfg.maxTokens - 1), ids[ids.length - 1]!];
    const L = ids.length;
    const feeds = {
      input_ids: new this.ort.Tensor(
        'int64',
        BigInt64Array.from(ids, (i: number) => BigInt(i)),
        [1, L],
      ),
      attention_mask: new this.ort.Tensor('int64', new BigInt64Array(L).fill(1n), [1, L]),
      token_type_ids: new this.ort.Tensor('int64', new BigInt64Array(L), [1, L]),
    };
    const result = await this.session!.run(feeds);
    const hidden = Object.values(result)[0]!;
    const D = hidden.dims[2]!;
    const v = new Float32Array(D);
    for (let j = 0; j < L; j++)
      for (let k = 0; k < D; k++) v[k] = (v[k] ?? 0) + (hidden.data[j * D + k] ?? 0);
    for (let k = 0; k < D; k++) v[k] = v[k]! / L;
    return normalize(v);
  }

  private async release(): Promise<void> {
    if (this.running || this.queue.length > 0) return;
    const s = this.session;
    this.session = null;
    await s?.release().catch(() => undefined);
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
