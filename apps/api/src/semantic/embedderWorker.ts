/// <reference path="./ort.d.ts" />
// Runs in a worker thread (embedder.ts): the tokenizer, the WebAssembly runtime and the model live here, so that
// ending the thread gives all their memory back to the system. A WebAssembly memory only grows, and the
// tokenizer's vocabulary and the weights are some 700 MB together: in the main thread they stayed for the life
// of the process after the model was released.
import { readFileSync } from 'node:fs';
import { parentPort, workerData } from 'node:worker_threads';
import { normalize } from './vector.ts';

export type WorkerInit = { modelDir: string; wasmDir: string | undefined; maxTokens: number };
/** To the worker: one already prefixed text. */
export type WorkerJob = { id: number; text: string };
/** From the worker: `ready` once (or `fatal` when the runtime did not start), then one reply per job. */
export type WorkerReply =
  | { ready: true }
  | { fatal: string }
  | { id: number; vec: Float32Array }
  | { id: number; error: string };

const init = workerData as WorkerInit;
const port = parentPort;

// biome-ignore lint/suspicious/noExplicitAny: the runtime is imported on demand and typed where it is used
type Ort = any;

async function start() {
  const ort: Ort = await import('onnxruntime-web');
  const { Tokenizer } = await import('@huggingface/tokenizers');
  const read = (f: string) => JSON.parse(readFileSync(`${init.modelDir}/${f}`, 'utf8'));
  const tokenizer = new Tokenizer(read('tokenizer.json'), read('tokenizer_config.json')) as {
    encode(text: string): { ids: number[] };
  };
  const env = ort.env.wasm;
  env.numThreads = 1;
  env.proxy = false;
  if (init.wasmDir) env.wasmPaths = init.wasmDir;
  const session = await ort.InferenceSession.create(
    readFileSync(`${init.modelDir}/onnx/model_quantized.onnx`),
    {
      executionProviders: ['wasm'],
      graphOptimizationLevel: 'all',
    },
  );

  async function one(text: string): Promise<Float32Array> {
    let ids = tokenizer.encode(text).ids;
    if (ids.length > init.maxTokens) ids = [...ids.slice(0, init.maxTokens - 1), ids[ids.length - 1]!];
    const L = ids.length;
    const feeds = {
      input_ids: new ort.Tensor(
        'int64',
        BigInt64Array.from(ids, (i: number) => BigInt(i)),
        [1, L],
      ),
      attention_mask: new ort.Tensor('int64', new BigInt64Array(L).fill(1n), [1, L]),
      token_type_ids: new ort.Tensor('int64', new BigInt64Array(L), [1, L]),
    };
    const result = await session.run(feeds);
    const hidden = Object.values(result)[0] as { data: Float32Array; dims: number[] };
    const D = hidden.dims[2]!;
    const v = new Float32Array(D);
    for (let j = 0; j < L; j++)
      for (let k = 0; k < D; k++) v[k] = (v[k] ?? 0) + (hidden.data[j * D + k] ?? 0);
    for (let k = 0; k < D; k++) v[k] = v[k]! / L;
    return normalize(v);
  }

  port?.on('message', (job: WorkerJob) => {
    one(job.text).then(
      (vec) => port.postMessage({ id: job.id, vec } satisfies WorkerReply),
      (err) =>
        port.postMessage({
          id: job.id,
          error: err instanceof Error ? err.message : String(err),
        } satisfies WorkerReply),
    );
  });
  port?.postMessage({ ready: true } satisfies WorkerReply);
}

start().catch((err) =>
  port?.postMessage({ fatal: err instanceof Error ? err.message : String(err) } satisfies WorkerReply),
);
