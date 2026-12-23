// How a real model does with the assistant's tools and prompt: the 25 questions of cases.ts, over the made-up mailbox of
// world.ts. It costs a few cents and nothing of anyone goes out. Never in CI, and nothing without a key:
//
//   AI_EVAL_KEY=... AI_EVAL_MODEL=mistralai/mistral-5-flash pnpm --filter @plimail/api eval:assistant
//
// AI_EVAL_BASE_URL: another compatible server than OpenRouter. Read the answers printed too.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { aiConfigFromEnv } from '../../src/ai/config.ts';
import { createTestDb, type TestDb } from '../../src/testing/db.ts';
import { casesFor } from './cases.ts';
import { createWorld } from './world.ts';

const KEY = process.env.AI_EVAL_KEY;
const MODEL = process.env.AI_EVAL_MODEL ?? 'mistralai/mistral-5-flash';
const BASE_URL = process.env.AI_EVAL_BASE_URL ?? 'https://openrouter.ai/api/v1';

describe.skipIf(!KEY || !!process.env.CI)(`the assistant on ${MODEL}`, () => {
  let t: TestDb;
  beforeAll(async () => {
    t = await createTestDb();
  });
  afterAll(async () => {
    await t?.close();
  });

  it.each(Object.entries(casesFor(MODEL)))('%s', async (_name, c) => {
    const config = aiConfigFromEnv({ AI_PROVIDERS: 'openai-compatible', AI_TIMEOUT_SECONDS: '120' });
    const w = await createWorld(t, config, {
      provider: 'openai-compatible',
      baseUrl: BASE_URL,
      model: MODEL,
      apiKey: KEY,
    });
    const started = Date.now();
    const a = await w.ask(c.ask, await c.context?.(w));
    const asked = typeof c.ask === 'string' ? c.ask : c.ask.at(-1)?.content;
    console.log(
      [
        `\n> ${asked}  (${((Date.now() - started) / 1000).toFixed(1)} s, ${a.model ?? 'model not named'})`,
        ...a.searches.map((q) => `  search: ${q}`),
        ...a.reads.map((r) => `  read: ${JSON.stringify(r).slice(0, 160)}`),
        ...(a.proposal ? [`  proposal: ${JSON.stringify(a.proposal)}`] : []),
        a.text || `  ${a.error}`,
      ].join('\n'),
    );
    expect(a.error).toBeNull();
    c.check(a, w);
  });
});
