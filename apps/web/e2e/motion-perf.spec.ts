// Smoothness numbers on the large mock mailbox (src/mocks/perfFixtures.ts): layout shift (CLS) while the
// list loads and while messages open, a fast scroll to row 5 000 (long tasks, dropped frames), and INP-style
// event durations while typing in the search field and in the composer. Writes
// `test-results/perf/<PERF_LABEL>.json`; the numbers are recorded, the assertions only catch a freeze.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';

const outDir = join(import.meta.dirname, '..', 'test-results', 'perf');
const label = process.env.PERF_LABEL ?? 'motion';
const file = join(outDir, `${label}.json`);

function record(name: string, value: unknown) {
  mkdirSync(outDir, { recursive: true });
  const all = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>) : {};
  all[name] = value;
  writeFileSync(file, `${JSON.stringify(all, null, 2)}\n`);
  console.log(`motion-perf (${label}) ${name}: ${JSON.stringify(value)}`);
}

const rowId = (n: number) => `00000000-0000-4000-8000-${String(10_000_000 + n).padStart(12, '0')}`;

test.setTimeout(240_000);
test.use({ reducedMotion: 'no-preference' });

type Probe = {
  longTasks: number[];
  shifts: number[];
  events: { name: string; duration: number }[];
  gaps: number[];
  gapping: boolean;
};

async function setUp(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __mockPerf: boolean; __probe: Probe };
    w.__mockPerf = true;
    const probe: Probe = { longTasks: [], shifts: [], events: [], gaps: [], gapping: false };
    w.__probe = probe;
    new PerformanceObserver((l) => {
      for (const e of l.getEntries()) probe.longTasks.push(Math.round(e.duration));
    }).observe({ type: 'longtask', buffered: true });
    new PerformanceObserver((l) => {
      for (const e of l.getEntries() as unknown as { value: number; hadRecentInput: boolean }[])
        if (!e.hadRecentInput) probe.shifts.push(e.value);
    }).observe({ type: 'layout-shift', buffered: true });
    new PerformanceObserver((l) => {
      for (const e of l.getEntries() as PerformanceEventTiming[])
        if (e.interactionId) probe.events.push({ name: e.name, duration: e.duration });
    }).observe({ type: 'event', durationThreshold: 16, buffered: true } as PerformanceObserverInit);
    let last = performance.now();
    const tick = (t: number) => {
      if (probe.gapping) probe.gaps.push(t - last);
      last = t;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}

const probeOf = (page: Page) =>
  page.evaluate(() => {
    const p = (window as unknown as { __probe: Probe }).__probe;
    return {
      cls: Math.round(p.shifts.reduce((a, b) => a + b, 0) * 1000) / 1000,
      shifts: p.shifts.length,
      longTasks: p.longTasks.length,
      maxLongTaskMs: Math.max(0, ...p.longTasks),
    };
  });

const listRegion = (page: Page) => page.getByRole('region', { name: 'Liste des mails' });

test('layout shift while the list loads and messages open', async ({ page }) => {
  await setUp(page);
  await page.goto('/mail');
  await expect(listRegion(page).locator('[data-row]').first()).toBeVisible();
  await page.waitForTimeout(2500);
  const load = await probeOf(page);
  for (const n of [3, 4, 5]) {
    await page.locator(`[data-msg-link="${rowId(n)}"]`).click();
    await expect(page.frameLocator('iframe[title="Contenu du mail"]').locator('body')).toContainText(
      rowId(n).slice(-8),
      { timeout: 15_000 },
    );
    await page.waitForTimeout(800);
  }
  const all = await probeOf(page);
  record('cls', { loadCls: load.cls, loadShifts: load.shifts, totalCls: all.cls, totalShifts: all.shifts });
});

test('a fast scroll down to row 5 000', async ({ page }) => {
  await setUp(page);
  await page.goto('/mail');
  await expect(listRegion(page).locator('[data-row]').first()).toBeVisible();
  const scroller = await listRegion(page).evaluateHandle((section) => {
    const el = [...section.querySelectorAll<HTMLElement>('div')].find(
      (d) => getComputedStyle(d).overflowY === 'auto',
    );
    if (!el) throw new Error('no scroller');
    return el;
  });
  await page.evaluate(() => {
    const p = (window as unknown as { __probe: Probe }).__probe;
    p.gaps = [];
    p.gapping = true;
  });
  const before = await probeOf(page);
  // Writes only (no layout read per frame), as a wheel does; the rows reached are counted every 20 frames.
  const reached = await scroller.evaluate(
    (el) =>
      new Promise<number>((resolve) => {
        const deadline = performance.now() + 150_000;
        let pos = el.scrollTop;
        let n = 0;
        const step = () => {
          pos += 240;
          el.scrollTop = pos;
          if (++n % 20 === 0) {
            const max = Math.max(
              0,
              ...[...el.querySelectorAll<HTMLElement>('[data-index]')].map((r) => Number(r.dataset.index)),
            );
            if (max >= 5000 || performance.now() > deadline) return resolve(max);
          }
          requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      }),
  );
  const after = await probeOf(page);
  const gaps = await page.evaluate(() => {
    const p = (window as unknown as { __probe: Probe }).__probe;
    p.gapping = false;
    const g = [...p.gaps].sort((a, b) => a - b);
    return {
      frames: g.length,
      p95: Math.round(g[Math.floor(g.length * 0.95)] ?? 0),
      max: Math.round(g.at(-1) ?? 0),
      dropped: g.filter((x) => x > 33).length,
    };
  });
  record('scroll5000', {
    reached,
    longTasks: after.longTasks - before.longTasks,
    maxLongTaskMs: after.maxLongTaskMs,
    frames: gaps.frames,
    frameP95Ms: gaps.p95,
    frameMaxMs: gaps.max,
    droppedFrames: gaps.dropped,
    cls: after.cls - before.cls,
  });
  expect(reached).toBeGreaterThanOrEqual(5000);
});

async function eventStats(page: Page, from: number) {
  return page.evaluate((from) => {
    const p = (window as unknown as { __probe: Probe }).__probe;
    const d = p.events
      .slice(from)
      .map((e) => e.duration)
      .sort((a, b) => a - b);
    return {
      interactions: d.length,
      maxMs: Math.round(d.at(-1) ?? 0),
      p98Ms: Math.round(d[Math.min(d.length - 1, Math.floor(d.length * 0.98))] ?? 0),
    };
  }, from);
}
const eventCount = (page: Page) =>
  page.evaluate(() => (window as unknown as { __probe: Probe }).__probe.events.length);

test('INP typing in the search field', async ({ page }) => {
  await setUp(page);
  await page.goto('/mail');
  await expect(listRegion(page).locator('[data-row]').first()).toBeVisible();
  const field = page.getByRole('searchbox', { name: 'Rechercher' });
  await field.click();
  const from = await eventCount(page);
  await page.keyboard.type('rapport hebdomadaire de novembre', { delay: 40 });
  await page.waitForTimeout(1200);
  record('inpSearch', await eventStats(page, from));
});

test('INP typing in the composer', async ({ page }) => {
  await setUp(page);
  await page.goto('/mail');
  await expect(listRegion(page).locator('[data-row]').first()).toBeVisible();
  await page.getByRole('button', { name: 'Écrire' }).click();
  const pane = page.getByRole('region', { name: 'Nouveau message' });
  await expect(pane.getByRole('textbox', { name: 'Corps du message' })).toBeVisible();
  await pane.getByRole('textbox', { name: 'Objet' }).click();
  const from = await eventCount(page);
  await page.keyboard.type('Objet de test pour la frappe', { delay: 40 });
  await pane.getByRole('textbox', { name: 'Corps du message' }).click();
  await page.keyboard.type(
    "Bonjour, ceci est un long texte pour mesurer la frappe dans l'éditeur. ".repeat(4),
    { delay: 25 },
  );
  await page.waitForTimeout(800);
  record('inpCompose', await eventStats(page, from));
});

test('INP of the key clicks: open a message, a menu, a folder', async ({ page }) => {
  await setUp(page);
  await page.goto('/mail');
  await expect(listRegion(page).locator('[data-row]').first()).toBeVisible();
  const from = await eventCount(page);
  await page.locator(`[data-msg-link="${rowId(6)}"]`).click();
  await page.waitForTimeout(1200);
  await page.keyboard.press('j');
  await page.waitForTimeout(800);
  await page.getByRole('button', { name: 'Écrire' }).click();
  await page.waitForTimeout(800);
  record('inpClicks', await eventStats(page, from));
});
