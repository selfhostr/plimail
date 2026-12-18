// The semantic index's settings from the environment (specs/search-semantic.md). PLIMAIL_SEMANTIC=0 (or
// false, off, no) turns the whole feature off; the other values fall back to the default when they are not
// whole numbers within their bounds.
import { fileURLToPath } from 'node:url';

export type SemanticConfig = {
  enabled: boolean;
  /** Directory with `tokenizer.json`, `tokenizer_config.json` and `onnx/model_quantized.onnx`. */
  modelDir: string;
  /** Model name stored with each vector: another name means the vectors are computed again. */
  model: string;
  /** Messages read from the database per round. */
  batch: number;
  /** Pause between two rounds. */
  paceMs: number;
  /** Threads of the WASM runtime: always 1, the indexer must stay a light background task. */
  threads: 1;
  /** Tokens of a message text (longer is cut). */
  maxTokens: number;
  /** Most vectors one search scores. */
  scanCap: number;
  /** Cosine under which a vector is not a hit. */
  minScore: number;
  /** Where the WASM files are, when not next to the runtime's own files. */
  wasmDir?: string;
};

export const SEMANTIC_MODEL = 'multilingual-e5-small-q8';

const whole = (raw: string | undefined, min: number, max: number, def: number): number => {
  const n = Number(raw?.trim());
  return raw?.trim() && Number.isInteger(n) && n >= min && n <= max ? n : def;
};

export function semanticConfig(env: Record<string, string | undefined>): SemanticConfig {
  const off = env.PLIMAIL_SEMANTIC?.trim().toLowerCase();
  const score = Number(env.PLIMAIL_SEMANTIC_MIN_SCORE?.trim());
  return {
    enabled: !['0', 'false', 'off', 'no'].includes(off ?? ''),
    // dist/server.mjs next to models/ in the image; a checkout sets the variable
    modelDir:
      env.PLIMAIL_SEMANTIC_MODEL_DIR?.trim() ||
      fileURLToPath(new URL('../models/multilingual-e5-small', import.meta.url)),
    model: SEMANTIC_MODEL,
    batch: whole(env.PLIMAIL_SEMANTIC_BATCH, 1, 32, 4),
    paceMs: whole(env.PLIMAIL_SEMANTIC_PACE_MS, 0, 60_000, 250),
    threads: 1,
    maxTokens: whole(env.PLIMAIL_SEMANTIC_MAX_TOKENS, 64, 512, 256),
    scanCap: whole(env.PLIMAIL_SEMANTIC_SCAN_CAP, 1000, 1_000_000, 100_000),
    minScore: env.PLIMAIL_SEMANTIC_MIN_SCORE?.trim() && score > 0 && score < 1 ? score : 0.83,
    wasmDir: env.PLIMAIL_SEMANTIC_WASM_DIR?.trim() || undefined,
  };
}
