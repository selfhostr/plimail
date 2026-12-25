// Performance on a large mailbox (src/mocks/perfFixtures.ts: 100 000 messages in 5 accounts, long threads):
// first paint of the INBOX, a fast scroll over 10 000 rows, opening a message and the next one, a folder
// change, and a storm of 500 `/ws` events a second for 10 s. Each scenario measures in the page (frames,
// long tasks over 50 ms, wall time) and writes `test-results/perf/<PERF_LABEL>.json`, the numbers of the PR.
// The assertions are on behaviour (no lost state) and on wide bounds a CI runner keeps without flaking: they
// catch a freeze or a list that stops paging, not a 10 % slowdown.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';

const outDir = join(import.meta.dirname, '..', 'test-results', 'perf');
const label = process.env.PERF_LABEL ?? 'run';
const file = join(outDir, `${label}.json`);

/** Adds a scenario's numbers to the file, so that a failing scenario keeps the others'. */
function record(name: string, value: unknown) {
  mkdirSync(outDir, { recursive: true });
  const all = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>) : {};
  all[name] = value;
  writeFileSync(file, `${JSON.stringify(all, null, 2)}\n`);
  console.log(`perf (${label}) ${name}: ${JSON.stringify(value)}`);
}

const ROW_BASE = 10_000_000;
const rowId = (unified: number) => `00000000-0000-4000-8000-${String(ROW_BASE + unified).padStart(12, '0')}`;
const FIRST_ACCOUNT = '00000000-0000-4000-8000-000000000101';

test.setTimeout(180_000);

type Probe = {
  longTasks: number[];
  frames: number;
  counting: boolean;
};

/** The large mailbox, and a recorder of long tasks and frames in the page. */
async function setUp(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __mockPerf: boolean; __probe: Probe };
    w.__mockPerf = true;
    const probe: Probe = { longTasks: [], frames: 0, counting: false };
    w.__probe = probe;
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) probe.longTasks.push(Math.round(e.duration));
    }).observe({ type: 'longtask', buffered: true });
    const tick = () => {
      if (probe.counting) probe.frames++;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}

type Window = { started: number; tasks: number };

async function startWindow(page: Page): Promise<Window> {
  return page.evaluate(() => {
    const probe = (window as unknown as { __probe: Probe }).__probe;
    probe.frames = 0;
    probe.counting = true;
    return { started: performance.now(), tasks: probe.longTasks.length };
  });
}

async function endWindow(page: Page, from: Window) {
  return page.evaluate((from) => {
    const probe = (window as unknown as { __probe: Probe }).__probe;
    probe.counting = false;
    const ms = performance.now() - from.started;
    const tasks = probe.longTasks.slice(from.tasks);
    return {
      ms: Math.round(ms),
      fps: Math.round((probe.frames / ms) * 1000),
      longTasks: tasks.length,
      maxLongTaskMs: Math.max(0, ...tasks),
      blockingMs: tasks.reduce((sum, d) => sum + d - 50, 0),
    };
  }, from);
}

const listRegion = (page: Page) => page.getByRole('region', { name: 'Liste des mails' });

/** The list's scrolling element: the one whose content is taller than itself. */
async function scrollerHandle(page: Page) {
  return listRegion(page).evaluateHandle((section) => {
    const el = [...section.querySelectorAll<HTMLElement>('div')].find(
      (d) => getComputedStyle(d).overflowY === 'auto',
    );
    if (!el) throw new Error('no scrolling element in the list');
    return el;
  });
}

function listRequests(page: Page) {
  return page.evaluate(
    () =>
      performance
        .getEntriesByType('resource')
        .filter((e) => /\/api\/mail\/messages\?/.test(e.name) && !/\/render/.test(e.name)).length,
  );
}

test('first paint of the unified INBOX', async ({ page }) => {
  await setUp(page);
  await page.goto('/mail');
  const firstRow = await page.waitForFunction(() => {
    if (!document.querySelector('[data-msg-link]')) return null;
    return performance.now();
  });
  const firstRowMs = Math.round((await firstRow.jsonValue()) as number);
  const stats = await page.evaluate(() => {
    const probe = (window as unknown as { __probe: Probe }).__probe;
    const scripts = performance
      .getEntriesByType('resource')
      .filter((e) => /\.js$/.test(new URL(e.name).pathname)) as PerformanceResourceTiming[];
    return {
      longTasks: probe.longTasks.length,
      maxLongTaskMs: Math.max(0, ...probe.longTasks),
      scripts: scripts.length,
      scriptBytes: scripts.reduce((n, e) => n + e.decodedBodySize, 0),
    };
  });
  record('firstPaint', { firstRowMs, ...stats });
  await expect(listRegion(page).locator('[data-row]').first()).toBeVisible();
  expect(firstRowMs).toBeLessThan(10_000);
});

test('the second page of the list is asked for once at the start', async ({ page }) => {
  await setUp(page);
  const asked: string[] = [];
  page.on('request', (r) => {
    const url = new URL(r.url());
    if (url.pathname === '/api/mail/messages') asked.push(url.searchParams.get('offset') ?? '0');
  });
  await page.goto('/mail');
  await expect(listRegion(page).locator('[data-row]').first()).toBeVisible();
  await expect.poll(() => asked).toContain('50');
  await page.waitForTimeout(1_500);
  expect(asked).toEqual([...new Set(asked)]);
});

test('a fast scroll over 10 000 rows pages in and keeps drawing', async ({ page }) => {
  await setUp(page);
  await page.goto('/mail');
  await expect(listRegion(page).locator('[data-row]').first()).toBeVisible();
  const scroller = await scrollerHandle(page);
  const before = await listRequests(page);
  const from = await startWindow(page);
  // 3 000 px a frame, about 50 rows: the scroll a flick on a trackpad gives, held until row 10 000 is drawn
  // (or 2 minutes have passed: the item reached is then the number).
  const reached = await scroller.evaluate(
    (el, target) =>
      new Promise<number>((resolve) => {
        const deadline = performance.now() + 120_000;
        const step = () => {
          el.scrollTop += 3000;
          const shown = [...el.querySelectorAll<HTMLElement>('[data-index]')].map((n) =>
            Number(n.dataset.index),
          );
          const max = Math.max(0, ...shown);
          if (max >= target) resolve(max);
          else if (performance.now() > deadline) resolve(max);
          else requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      }),
    10_000,
  );
  const window = await endWindow(page, from);
  const requests = (await listRequests(page)) - before;
  record('scroll10k', { ...window, reachedItem: reached, listRequests: requests });
  expect(reached).toBeGreaterThanOrEqual(10_000);
  // Rows are drawn at the new place, not a blank list.
  await expect(listRegion(page).locator('[data-row]').first()).toBeVisible();
  expect(window.ms).toBeLessThan(90_000);
});

/** Clicks the row's link in the page and waits for its body in the reading pane. Returns the milliseconds. */
async function openTimed(page: Page, id: string) {
  return page.evaluate(
    (id) =>
      new Promise<number>((resolve, reject) => {
        const link = document.querySelector<HTMLElement>(`[data-msg-link="${id}"]`);
        if (!link) return reject(new Error(`no row ${id}`));
        const started = performance.now();
        link.click();
        const deadline = started + 30_000;
        const check = () => {
          const frame = document.querySelector<HTMLIFrameElement>('iframe[title="Contenu du mail"]');
          const text = frame?.contentDocument?.body?.textContent ?? '';
          if (frame && text.includes(id.slice(-8)) && frame.clientHeight > 0) {
            resolve(Math.round(performance.now() - started));
          } else if (performance.now() > deadline) reject(new Error(`body of ${id} not shown`));
          else requestAnimationFrame(check);
        };
        requestAnimationFrame(check);
      }),
    id,
  );
}

test('opening a message, then the next one', async ({ page }) => {
  await setUp(page);
  await page.goto('/mail');
  await expect(page.locator(`[data-msg-link="${rowId(3)}"]`)).toBeVisible();
  const from = await startWindow(page);
  const openMs = await openTimed(page, rowId(3));
  // The reader goes down the list: the next message is what is opened next.
  await page.waitForTimeout(500);
  const nextMs = await openTimed(page, rowId(4));
  const window = await endWindow(page, from);
  record('open', { openMs, nextMs, longTasks: window.longTasks, maxLongTaskMs: window.maxLongTaskMs });
  await expect(page).toHaveURL(new RegExp(`m=${rowId(4)}`));
  expect(openMs).toBeLessThan(10_000);
  expect(nextMs).toBeLessThan(10_000);
});

test('changing folder, and back', async ({ page }) => {
  await setUp(page);
  await page.goto('/mail');
  await expect(listRegion(page).locator('[data-row]').first()).toBeVisible();
  const go = (href: string, account: number | null) =>
    page.evaluate(
      ({ href, account }) =>
        new Promise<number>((resolve, reject) => {
          const link = document.querySelector<HTMLElement>(`nav a[href="${href}"]`);
          if (!link) return reject(new Error(`no link ${href}`));
          const started = performance.now();
          link.click();
          const check = () => {
            const row = document.querySelector<HTMLElement>('[data-row]');
            const n = Number(row?.dataset.row?.slice(-12)) - 10_000_000;
            const right = account === null ? n === 0 : n % 5 === account && location.pathname === href;
            if (row && right) resolve(Math.round(performance.now() - started));
            else if (performance.now() - started > 30_000) reject(new Error(`${href} not shown`));
            else requestAnimationFrame(check);
          };
          requestAnimationFrame(check);
        }),
      { href, account },
    );
  await expect(page.locator(`nav a[href="/mail/${FIRST_ACCOUNT}/INBOX"]`)).toBeVisible();
  const from = await startWindow(page);
  const toFolderMs = await go(`/mail/${FIRST_ACCOUNT}/INBOX`, 0);
  const backMs = await go('/mail', null);
  const window = await endWindow(page, from);
  record('folderChange', {
    toFolderMs,
    backMs,
    longTasks: window.longTasks,
    maxLongTaskMs: window.maxLongTaskMs,
  });
  expect(toFolderMs).toBeLessThan(10_000);
});

test('a storm of 500 /ws events a second for 10 s neither freezes the screen nor loses its state', async ({
  page,
}) => {
  await setUp(page);
  const open = rowId(2);
  const clicked = rowId(10);
  await page.goto(`/mail?m=${open}`);
  const list = listRegion(page);
  await expect(page.frameLocator('iframe[title="Contenu du mail"]').getByText(/Paragraphe 1 /)).toBeVisible();
  // The keyboard cursor sits on another row than the open one.
  const cursor = list.locator(`[data-msg-link="${rowId(6)}"]`);
  await cursor.focus();
  await expect(list.locator(`[data-row="${clicked}"]`)).toBeVisible();

  // The same 10 ms timer for 2 s with nothing sent: what this page and this machine allow, the yardstick of
  // the storm's numbers (a loaded CI runner slows both alike).
  const quietFrom = await startWindow(page);
  const quietTicksPerS = await page.evaluate(
    () =>
      new Promise<number>((resolve) => {
        let ticks = 0;
        const started = performance.now();
        const timer = setInterval(() => {
          ticks++;
          const elapsed = performance.now() - started;
          if (elapsed >= 2_000) {
            clearInterval(timer);
            resolve((ticks / elapsed) * 1000);
          }
        }, 10);
      }),
  );
  const quiet = await endWindow(page, quietFrom);

  const from = await startWindow(page);
  const storm = await page.evaluate(
    ({ ids, clicked }) =>
      new Promise<{ sent: number; starred: Record<string, boolean>; clickMs: number }>((resolve) => {
        type Control = {
          broadcast: (e: unknown) => void;
          setStarred: (id: string, v: boolean) => void;
        };
        const control = (window as unknown as { __mockControl: Control }).__mockControl;
        const account = '00000000-0000-4000-8000-000000000101';
        const starred: Record<string, boolean> = {};
        let sent = 0;
        let clickMs = -1;
        const started = performance.now();
        const send = () => {
          const kind = sent % 10;
          if (kind < 4) {
            // A flag change on the server, as another client would make it.
            const id = ids[sent % ids.length] as string;
            const value = !starred[id];
            starred[id] = value;
            control.setStarred(id, value);
            control.broadcast({
              type: 'message_flags',
              accountId: account,
              changes: [{ id, is_starred: value }],
            });
          } else if (kind < 7) {
            control.broadcast({ type: 'backfill_progress', accountId: account, synced: sent, total: 50_000 });
          } else if (kind < 9) {
            control.broadcast({ type: 'folder_counts', accountId: account });
          } else {
            control.broadcast({
              type: 'new_messages',
              accountId: account,
              folder: 'INBOX',
              messages: [],
              count: 1,
              alertMessages: [],
              alertCount: 0,
            });
          }
          sent++;
        };
        // 5 events every 10 ms: 500 a second.
        const timer = setInterval(() => {
          for (let i = 0; i < 5; i++) send();
          const elapsed = performance.now() - started;
          if (clickMs < 0 && elapsed > 5_000) {
            // Halfway, the user stars a message: how long until the screen says so.
            clickMs = 0;
            // The star, not the selection box beside it, which is also a toggle.
            const star = document.querySelector<HTMLElement>(
              `[data-row="${clicked}"] button[aria-label="Suivre ce mail"]`,
            );
            const t0 = performance.now();
            star?.click();
            const check = () => {
              if (star?.getAttribute('aria-pressed') === 'true') clickMs = Math.round(performance.now() - t0);
              else requestAnimationFrame(check);
            };
            requestAnimationFrame(check);
          }
          if (elapsed >= 10_000) {
            clearInterval(timer);
            resolve({ sent, starred, clickMs });
          }
        }, 10);
      }),
    { ids: Array.from({ length: 21 }, (_, i) => rowId(i)).filter((id) => id !== clicked), clicked },
  );
  const window = await endWindow(page, from);

  // Then the screen settles on the server's state, with nothing the user had lost.
  const settleFrom = Date.now();
  for (const [id, value] of Object.entries(storm.starred)) {
    const row = list.locator(`[data-row="${id}"]`);
    if (value) await expect(row).toHaveAttribute('data-starred', 'true', { timeout: 30_000 });
    else await expect(row).not.toHaveAttribute('data-starred', { timeout: 30_000 });
  }
  const settleMs = Date.now() - settleFrom;
  // Share of the timer's ticks that still ran, and of the frames that were still drawn, during the storm.
  const sentRatio = storm.sent / 5 / ((quietTicksPerS * window.ms) / 1000);
  const fpsRatio = window.fps / Math.max(1, quiet.fps);
  record('wsStorm', {
    ...window,
    sent: storm.sent,
    sentRatio: Math.round(sentRatio * 100) / 100,
    fpsRatio: Math.round(fpsRatio * 100) / 100,
    clickToStarMs: storm.clickMs,
    settleMs,
  });

  await expect(list.locator(`[data-row="${clicked}"]`)).toHaveAttribute('data-starred', 'true');
  await expect(page).toHaveURL(new RegExp(`m=${open}`));
  await expect(list.locator(`[data-row="${open}"]`)).toHaveAttribute('data-selected', 'true');
  await expect(page.frameLocator('iframe[title="Contenu du mail"]').getByText(/Paragraphe 1 /)).toBeVisible();
  await expect(cursor).toBeFocused();
  // `sentRatio` and `fpsRatio` are recorded, not asserted: on a machine short of CPU the storm itself (the
  // mock socket and the app) cannot keep up whatever the code, and a bound would flake. On an idle machine,
  // main before the batching gave 0.3 and 0.5, this code about 1 and 1. The batching is asserted in
  // src/app/eventBatch.test.ts.
  expect(storm.clickMs).toBeGreaterThan(0);
  expect(storm.clickMs).toBeLessThan(3_000);
  expect(window.maxLongTaskMs).toBeLessThan(2_000);
});
