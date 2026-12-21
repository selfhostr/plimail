import { describe, expect, it } from 'vitest';
import { idleDelay, MODEL_IDLE_MS, PASSAGE_IDLE_MS } from './embedder.ts';

describe('how long the model stays loaded', () => {
  it('a minute after messages, ten after a search, whatever came between', () => {
    const now = 1_000_000_000;
    expect(idleDelay(now, 0)).toBe(PASSAGE_IDLE_MS);
    expect(idleDelay(now, now)).toBe(MODEL_IDLE_MS);
    // messages embedded 4 minutes after a search do not cut its ten minutes short, nor start them again
    expect(idleDelay(now, now - 4 * 60_000)).toBe(MODEL_IDLE_MS - 4 * 60_000);
    expect(idleDelay(now, now - MODEL_IDLE_MS)).toBe(PASSAGE_IDLE_MS);
  });
});
