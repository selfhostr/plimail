// Network calls of the web app against the MSW fixtures: what the page asks of /api in each situation.
// Writes `test-results/netcalls/<NETCALLS_LABEL>.json`, the numbers behind the perf PR (not assertions).
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';

const label = process.env.NETCALLS_LABEL ?? 'run';
const outDir = join(import.meta.dirname, '..', 'test-results', 'netcalls');
const result: Record<string, unknown> = {};
test.setTimeout(240_000);
test.afterAll(() => {
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, `${label}.json`), `${JSON.stringify(result, null, 2)}\n`);
});

type Tally = { total: number; byRoute: Record<string, number>; dupes: Record<string, number> };

/** Counts the /api requests from now on, by "METHOD path" without the query's values. */
function tally(page: Page) {
  const seen: string[] = [];
  const on = (req: { url(): string; method(): string }) => {
    const u = new URL(req.url());
    if (!u.pathname.startsWith('/api/')) return;
    seen.push(`${req.method()} ${u.pathname}${u.search}`);
  };
  page.on('request', on);
  return {
    reset: () => seen.splice(0),
    read(): Tally {
      const byRoute: Record<string, number> = {};
      const full: Record<string, number> = {};
      for (const s of seen) {
        const k = s.replace(/\?.*/, '').replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, ':id');
        byRoute[k] = (byRoute[k] ?? 0) + 1;
        full[s] = (full[s] ?? 0) + 1;
      }
      const dupes = Object.fromEntries(Object.entries(full).filter(([, n]) => n > 1));
      return { total: seen.length, byRoute, dupes };
    },
  };
}

async function ready(page: Page) {
  await page.goto('/mail');
  await expect(page.locator('[data-msg-link]').first()).toBeVisible();
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(1_000);
}

test('opening the app', async ({ page }) => {
  const t = tally(page);
  await page.goto('/mail');
  await expect(page.locator('[data-msg-link]').first()).toBeVisible();
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(3_000);
  result.open = t.read();
  const weight = await page.evaluate(() => {
    const r = performance.getEntriesByType('resource') as PerformanceResourceTiming[];
    const js = r.filter((e) => /\.js(\?|$)/.test(e.name));
    return {
      scripts: js.length,
      scriptDecodedBytes: js.reduce((n, e) => n + e.decodedBodySize, 0),
      scriptTransferBytes: js.reduce((n, e) => n + e.encodedBodySize, 0),
    };
  });
  result.openWeight = weight;
});

test('five minutes idle', async ({ page }) => {
  await page.clock.install();
  await ready(page);
  const t = tally(page);
  for (let i = 0; i < 30; i++) {
    await page.clock.runFor(10_000);
    await page.waitForTimeout(40);
  }
  await page.waitForTimeout(500);
  result.idle5min = t.read();
});

test('window focus and visibility', async ({ page }) => {
  await ready(page);
  const t = tally(page);
  await page.evaluate(() => {
    window.dispatchEvent(new Event('blur'));
    window.dispatchEvent(new Event('focus'));
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await page.waitForTimeout(1_500);
  result.focus = t.read();
});

test('opening a mail, then the next', async ({ page }) => {
  await ready(page);
  const links = page.locator('[data-msg-link]');
  const t = tally(page);
  await links.nth(1).click();
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(1_200);
  result.openMail = t.read();
  t.reset();
  await links.nth(2).click();
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(1_200);
  result.openNextMail = t.read();
});

test('changing folder and back', async ({ page }) => {
  await ready(page);
  const t = tally(page);
  const folder = page.locator('nav a[href^="/mail/"]').first();
  await folder.click();
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(1_000);
  result.folder = t.read();
  t.reset();
  await page.locator('nav a[href="/mail"]').first().click();
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(1_000);
  result.folderBack = t.read();
});

const EVENTS: Record<string, unknown> = {
  new_messages: {
    type: 'new_messages',
    accountId: '00000000-0000-4000-8000-000000000101',
    folder: 'INBOX',
    messages: [],
    count: 1,
    alertMessages: [],
    alertCount: 0,
  },
  message_flags: {
    type: 'message_flags',
    accountId: '00000000-0000-4000-8000-000000000101',
    changes: [{ id: '00000000-0000-4000-8000-000000000001', is_read: true }],
  },
  folder_counts: { type: 'folder_counts', accountId: '00000000-0000-4000-8000-000000000101' },
  sync_complete: { type: 'sync_complete', accountId: '00000000-0000-4000-8000-000000000101' },
};

for (const [name, event] of Object.entries(EVENTS)) {
  test(`ws event ${name}`, async ({ page }) => {
    await page.addInitScript(() => {
      (window as unknown as { __mockPerf: boolean }).__mockPerf = false;
    });
    await ready(page);
    const t = tally(page);
    await page.evaluate((e) => {
      (window as unknown as { __mockControl: { broadcast(e: unknown): void } }).__mockControl.broadcast(e);
    }, event);
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(1_500);
    result[`ws_${name}`] = t.read();
  });
}
