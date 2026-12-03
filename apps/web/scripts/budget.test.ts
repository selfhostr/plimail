import { describe, expect, it } from 'vitest';
import { initialAssets, overBudget } from './budget.ts';

describe('the bundle budget', () => {
  it('counts the entry script, its preloads and stylesheets, not what loads later', () => {
    const html = `<!doctype html><html><head>
      <script type="module" crossorigin src="/assets/index-a1.js"></script>
      <link rel="modulepreload" crossorigin href="/assets/vendor-b2.js">
      <link rel="stylesheet" crossorigin href="/assets/index-c3.css">
      <link rel="icon" href="/favicon.svg">
      <link rel="stylesheet" href="https://fonts.example/x.css">
      </head><body><script>window.x = 1</script></body></html>`;
    expect(initialAssets(html)).toEqual(['assets/index-a1.js', 'assets/vendor-b2.js', 'assets/index-c3.css']);
  });

  it('fails above the budget plus its tolerance only', () => {
    const budget = { initialGzipBytes: 100_000, tolerance: 0.1 };
    expect(overBudget(100_000, budget)).toBeNull();
    expect(overBudget(110_000, budget)).toBeNull();
    expect(overBudget(110_001, budget)).toMatch(/over the budget of 100000 \+ 10 % = 110000/);
  });
});
