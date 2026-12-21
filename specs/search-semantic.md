# Search by meaning

Status: design (phase 1). Branches: `mathieu/semantic-search-migrations` (table 0082), `mathieu/semantic-search`.

Goal: a search such as "the quote for the kitchen" finds a mail titled "Offerte Küchenrenovation", with the
mail text turned into vectors ON the instance. No text, no query and no vector ever leaves it. Full-text
search (`plimail_search_text` + trigram GIN) stays the base; meaning is added to it, behind a flag.

## Model

`multilingual-e5-small` (intfloat, MIT), the int8 ONNX export of Xenova (`onnx/model_quantized.onnx`, 118 MB;
weights follow the MIT licence of the base model). 384 dimensions, 12 layers, 100 languages including FR, EN
and DE, input prefixes `passage: ` (mails) and `query: ` (searches), mean pooling, L2 normalised.

Why this one: it is a small multilingual embedder (118 M parameters, 384 dimensions) with a permissive licence
and retrieval-oriented training; English-only models (bge-small, all-MiniLM) would fail on the FR/DE mail of
a Swiss mailbox, and the base and large e5 are 3 to 10 times heavier. Checked on the real model: a French or
English query finds a German offer, and an unrelated query finds nothing (test `real model`).

Runtime: `onnxruntime-web` (MIT, WebAssembly backend, runs in Node) and `@huggingface/tokenizers`
(Apache-2.0, pure JS, no dependency). Not `onnxruntime-node` / transformers.js: measured on the build machine, the
native binding does not load on Alpine (`ERR_DLOPEN_FAILED`, glibc only) and the runtime image is Alpine with
a bare `node` binary; the npm package also weighs 536 MB (CUDA providers). WASM runs on musl, glibc and arm64
alike, at about a third of the native speed (see the estimates).

Weights: shipped IN the image, fetched at build time from a pinned Hugging Face revision
(`Xenova/multilingual-e5-small@761b726d`) and verified by sha256 (model `f80102d3...c193`, tokenizer
`0b44a9d7...4c39`), under `/app/models/multilingual-e5-small`. The running instance never downloads
anything (no egress, works offline). `PLIMAIL_SEMANTIC_MODEL_DIR` points elsewhere (a volume, a bigger
model with the same layout). Without the files the feature is simply off (see Degradation).

## What is embedded

One vector per message, one text: `passage: ` + subject + newline + sender name + newline + body text
(`body_text`, or `snippet` when the body was left out by the body indexer: `body_index_skips`). Whitespace is
collapsed, the tokenizer truncates at 256 tokens (`PLIMAIL_SEMANTIC_MAX_TOKENS`, 64 to 512), which is about
the first 900 characters of the body: the topic of a mail is in its start, and the cost is linear in tokens.
No multi-chunk indexing in this iteration (it would multiply rows and CPU by the mail length).

When: after the body indexer. A message is a candidate when it is not deleted, has no vector for the current
model, and has a `body_text` or a `body_index_skips` row; on an account whose body indexer is off (poll-only,
`PLIMAIL_BODY_INDEX=0`), every message is a candidate with subject and snippet. Newest first, one worker for
the whole instance (accounts taken in turn), batches of 4 (`PLIMAIL_SEMANTIC_BATCH`), a pause of 250 ms
between batches (`PLIMAIL_SEMANTIC_PACE_MS`), 1 ONNX thread (`PLIMAIL_SEMANTIC_THREADS`). Resumable by
construction: the queue is "messages without a row in `message_embeddings`", so a restart continues where it
stopped; changing the model name re-embeds (rows of another model are ignored, then purged). An info line
every 10 minutes: `semantic index: filled/total`. `PLIMAIL_SEMANTIC=0` turns everything off (no worker, no
model load, search is full-text only).

Low priority: the model runs on exactly 1 thread (not configurable), one mail at a time with a pause
(`PLIMAIL_SEMANTIC_PACE_MS`) between two. The worker waits while the user acted in the last 8 s (the body
indexer's signal) or a sync of the account runs, and starts an account only once its body indexing is `done`
(an account whose body indexer is off or poll-only is embedded at once, from subject and snippet).

## Storage

Plimail's Postgres is `postgres:16` (docker-compose.example.yml, lab, CI), which has NO pgvector, and the
operator may use any managed Postgres. So the baseline cannot depend on the `vector` extension:

- table `message_embeddings` (migration 0082, new table only): `message_id` PK (cascade), `account_id`
  (cascade), `model`, `dims`, `vec bytea`, `embedded_at`. `vec` = 4-byte float32 scale + 384 int8 (the L2
  normalised vector scaled by max |x|): 388 bytes, cosine error below 1 %.
- search = brute force: the vectors of the scope (enabled accounts, after the query's `from:`/`after:`/`in:`
  filters), newest first, capped at `PLIMAIL_SEMANTIC_SCAN_CAP` (100 000), are read by Postgres and scored in
  Node (384 int8 products each). 20 000 mails: 8 MB read, about 10 ms of arithmetic.
- pgvector later: it is detectable at runtime (`SELECT 1 FROM pg_available_extensions WHERE name = 'vector'`
  and `CREATE EXTENSION IF NOT EXISTS vector` in a `DO ... EXCEPTION` block, as `pg_trgm` is in the core
  migrations). Not used now: one more path to test and no gain below ~200 000 mails. A later migration can add
  a `vector(384)` table and an HNSW index for such instances; `message_embeddings` stays the source.

## Hybrid ranking

`searchMessages` (apps/api/src/mail/search.ts) gets an optional `semantic` service. With it, and a query that
has free words:

1. full-text leg: the existing search (every word must appear), top N in its order (date), rank = position.
2. vector leg: the free words embedded as `query: ...`, scored against the scope, filters applied
   (`from:`, `after:`, `in:`, `label:`, negations), keeping the scores above `PLIMAIL_SEMANTIC_MIN_SCORE`
   (0.83: e5 cosines are crowded between 0.75 and 0.9, related mail scores 0.84 to 0.87, unrelated 0.76 to
   0.82) and within 0.06 of the best hit.
3. Reciprocal rank fusion, `score = sum(1 / (60 + rank))` over the legs a message appears in, ties in the
   order of the full-text leg (newest first).
   A message found by both rises; one found by only one leg stays in the list. Pages are cut from the fused list.

A query with only operators (`from:marc`) is not embedded. Same code serves `GET /api/search/messages` and the
`search_mail` tool of the AI assistant (apps/api/src/ai/search.ts calls `searchMessages`): the tool sees "words
that must all appear" less, a descriptive query works. The tool gets the same org/account scope as today: the
scope is computed by the same plan (`planSearch`), nothing else reads vectors.

## Degradation

Flag off, no model files, WASM load failure, embedding error, empty table: `semantic` is absent or throws
`SemanticUnavailable`, the search answers with the full-text leg alone, exactly as before (one warning per
cause, not per search). The worker backs off 5 minutes on repeated errors.

## Health

`AccountHealthReport.semantic`, next to `bodyIndex`: `{ state: running|paused|done|off, filled, total }` per
account (admin or health token only). `paused`: waiting for the body indexer or the user's search.

## Estimates, 20 000 mails

Measured on the build machine (x86_64, 2 CPUs given to the container), 200 synthetic FR/EN/DE mails of 300 to 1500
characters, 256 tokens max, batches of 8, int8 model:

| runtime                                  | threads | ms per mail | RSS          |
| ---------------------------------------- | ------- | ----------- | ------------ |
| onnxruntime-node (glibc, reference only) | 1 / 2   | 227 / 126   | 650 MB       |
| onnxruntime-web WASM (chosen)            | 1 / 2   | 703 / 418   | 350 / 660 MB |

- CPU: WASM, 1 thread: 0.7 s per mail, 20 000 mails in about 3.9 h of one core (the default: one core at the
  pace above, plus the 250 ms pauses, so roughly 4.3 h); 2 threads 2.3 h. One mail more costs 0.7 s, so an
  active mailbox is at most 15 minutes behind. A query costs about 20 ms (a short text). Loading the model takes 4 s.
- RAM: some 600 MB while the model is loaded (weights, WASM memory, tokenizer), in a worker thread that is ended
  10 minutes after the last search, or 1 minute after the last mail embedded: all of it goes back to the system.
  New mail is embedded in groups, every 15 minutes, so that a mail now and then does not keep the model loaded;
  the words of a new mail are found at once. A search loads the model on demand.
- Disk: 388 bytes of vector per mail, about 450 bytes with the row and the primary key: 20 000 mails = 9 MB
  (a float32 table would be 34 MB). No other index.
- Image: model 118 MB + tokenizer 17 MB + WASM runtime 11 MB + JS: about +150 MB on the 251 MB image.
- Search: a query embedding about 20 ms, then the scan of 20 000 vectors about 60 ms (read 8 MB plus scoring).

## Tests

RRF ordering; a semantic-only hit (other language, synonym) with a deterministic fake embedder, plus one
real-model test gated by `PLIMAIL_SEMANTIC_MODEL_DIR`; resume after a restart; no-model fallback; account/org
isolation; flag off.
