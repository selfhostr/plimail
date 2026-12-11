// How the mail list feels under the keyboard and the mouse, on the large mock mailbox (src/mocks/perfFixtures.ts):
// a held ↓ (frame gaps, long tasks, keydown-to-paint), and a click on a row (until the subject, then the body,
// is on screen). Writes `test-results/perf/<PERF_LABEL>.json`; the numbers are recorded, the assertions only catch
// a regression well past them.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';

const outDir = join(import.meta.dirname, '..', 'test-results', 'perf');
const label = process.env.PERF_LABEL ?? 'list';
const file = join(outDir, `${label}.json`);

function record(name: string, value: unknown) {
  mkdirSync(outDir, { recursive: true });
  const all = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>) : {};
  all[name] = value;
  writeFileSync(file, `${JSON.stringify(all, null, 2)}\n`);
  console.log(`list-perf (${label}) ${name}: ${JSON.stringify(value)}`);
}

test.setTimeout(180_000);
test.use({ reducedMotion: 'no-preference' });

type Probe = { longTasks: number[]; keys: number[]; gaps: number[]; gapping: boolean };

async function setUp(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __mockPerf: boolean; __probe: Probe };
    w.__mockPerf = true;
    const probe: Probe = { longTasks: [], keys: [], gaps: [], gapping: false };
    w.__probe = probe;
    new PerformanceObserver((l) => {
      for (const e of l.getEntries()) if (probe.gapping) probe.longTasks.push(Math.round(e.duration));
    }).observe({ type: 'longtask', buffered: true });
    new PerformanceObserver((l) => {
      for (const e of l.getEntries() as PerformanceEventTiming[])
        if (probe.gapping && e.name === 'keydown') probe.keys.push(e.duration);
    }).observe({ type: 'event', durationThreshold: 0, buffered: true } as PerformanceObserverInit);
    let last = performance.now();
    const tick = (t: number) => {
      if (probe.gapping) probe.gaps.push(t - last);
      last = t;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}

const pct = (xs: number[], p: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return Math.round((s[Math.min(s.length - 1, Math.floor((s.length - 1) * p))] ?? 0) * 10) / 10;
};

const listRegion = (page: Page) => page.getByRole('region', { name: 'Liste des mails' });

async function openList(page: Page) {
  await setUp(page);
  await page.goto('/mail');
  await expect(listRegion(page).locator('[data-row]').first()).toBeVisible();
  await page.waitForTimeout(1500);
}

test('a held ↓ through the list: frame gaps and keydown to paint', async ({ page, browser }) => {
  await openList(page);
  await listRegion(page).locator('[data-msg-link]').first().focus();
  const trace = process.env.PERF_TRACE ? join(outDir, `${label}-arrow.trace.json`) : null;
  if (trace) {
    mkdirSync(outDir, { recursive: true });
    await browser.startTracing(page, { path: trace, categories: ['devtools.timeline'] });
  }
  await page.evaluate(() => {
    (window as unknown as { __probe: Probe }).__probe.gapping = true;
  });
  // A held key repeats about every 33 ms: 60 repeats, then the key is let go.
  for (let i = 0; i < 60; i++) {
    await page.keyboard.down('ArrowDown');
    await page.waitForTimeout(33);
  }
  await page.keyboard.up('ArrowDown');
  await page.waitForTimeout(600);
  if (trace) await browser.stopTracing();
  const r = await page.evaluate(() => {
    const p = (window as unknown as { __probe: Probe }).__probe;
    p.gapping = false;
    return { gaps: p.gaps, keys: p.keys, longTasks: p.longTasks };
  });
  const result = {
    keydownP50Ms: pct(r.keys, 0.5),
    keydownP95Ms: pct(r.keys, 0.95),
    keydownMaxMs: pct(r.keys, 1),
    frameP95Ms: pct(r.gaps, 0.95),
    frameMaxMs: pct(r.gaps, 1),
    framesOver33: r.gaps.filter((g) => g > 33.4).length,
    longTasks: r.longTasks.length,
    longTaskMaxMs: Math.max(0, ...r.longTasks),
  };
  record('heldArrow', result);
  expect(result.keydownP95Ms).toBeLessThan(200);
});

test('a click on a row: until its subject, then its body, are on screen', async ({ page }) => {
  await openList(page);
  const samples: { header: number; body: number }[] = [];
  for (const n of [3, 5, 7, 9, 11, 13]) {
    const row = listRegion(page).locator('[data-row]').nth(n);
    const box = await row.boundingBox();
    if (!box) throw new Error('no row');
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    // A hand that comes to rest on a row, then clicks.
    await page.waitForTimeout(120);
    const wait = page.evaluate(() => {
      return new Promise<{ header: number; body: number }>((resolve) => {
        const pane = () => document.querySelector('section[aria-label="Lecture"]');
        const before = pane()?.querySelector('h2')?.textContent ?? null;
        const beforeFrame = pane()?.querySelector('iframe') ?? null;
        let t0 = 0;
        let header = 0;
        document.addEventListener('click', () => (t0 = performance.now()), { capture: true, once: true });
        const check = () => {
          if (t0) {
            const subject = pane()?.querySelector('h2')?.textContent ?? null;
            if (!header && subject !== null && subject !== before) header = performance.now() - t0;
            const frame = pane()?.querySelector('iframe') as HTMLIFrameElement | null;
            const doc = frame?.contentDocument;
            if (
              header &&
              frame &&
              frame !== beforeFrame &&
              doc &&
              doc.URL !== 'about:blank' &&
              doc.readyState === 'complete' &&
              (doc.body?.textContent?.trim().length ?? 0) > 0
            ) {
              resolve({ header: Math.round(header), body: Math.round(performance.now() - t0) });
              return;
            }
          }
          requestAnimationFrame(check);
        };
        requestAnimationFrame(check);
      });
    });
    await page.mouse.down();
    await page.waitForTimeout(80);
    await page.mouse.up();
    samples.push(await wait);
    await page.waitForTimeout(400);
  }
  const result = {
    headerP50Ms: pct(
      samples.map((s) => s.header),
      0.5,
    ),
    headerMaxMs: Math.max(...samples.map((s) => s.header)),
    bodyP50Ms: pct(
      samples.map((s) => s.body),
      0.5,
    ),
    bodyMaxMs: Math.max(...samples.map((s) => s.body)),
    samples,
  };
  record('click', result);
  expect(result.headerP50Ms).toBeLessThan(1000);
});
