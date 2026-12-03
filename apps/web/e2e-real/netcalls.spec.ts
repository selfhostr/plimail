// What the page asks of the real API (lab IMAP, real engine and /ws push) in each situation: on opening,
// during 5 minutes of idle, opening a mail then the next, a star, a folder change, a mail arriving live.
// Writes `test-results-real/netcalls/<NETCALLS_LABEL>.json`: numbers for the perf PR, not assertions.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, row, test } from './fixtures.ts';

const label = process.env.NETCALLS_LABEL ?? 'run';
const outDir = join(import.meta.dirname, '..', 'test-results-real', 'netcalls');
const IDLE_MS = Number(process.env.NETCALLS_IDLE_MS ?? 300_000);

test.setTimeout(IDLE_MS + 240_000);

function tally(page: Page) {
  const calls: string[] = [];
  const frames: string[] = [];
  page.on('request', (req) => {
    const u = new URL(req.url());
    if (u.pathname.startsWith('/api/')) calls.push(`${req.method()} ${u.pathname}`);
  });
  page.on('websocket', (ws) => {
    ws.on('framereceived', (f) => {
      try {
        frames.push(String((JSON.parse(String(f.payload)) as { type?: string }).type));
      } catch {}
    });
  });
  const byRoute = (items: string[]) => {
    const out: Record<string, number> = {};
    for (const c of items) {
      const k = c.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, ':id');
      out[k] = (out[k] ?? 0) + 1;
    }
    return Object.fromEntries(Object.entries(out).sort((a, b) => b[1] - a[1]));
  };
  return {
    take() {
      const r = { total: calls.length, ws: frames.length, byRoute: byRoute(calls), wsTypes: byRoute(frames) };
      calls.length = 0;
      frames.length = 0;
      return r;
    },
  };
}

test('calls of the page to the real API', async ({ page, mailbox }) => {
  const result: Record<string, unknown> = {};
  const mails = Array.from({ length: 12 }, (_, i) =>
    mailbox.mail({
      subject: `Sujet ${String(i + 1).padStart(2, '0')}`,
      from: `Alice ${i} <alice${i}@example.test>`,
      text: `Corps ${i + 1}`,
    }),
  );
  for (const m of mails) await mailbox.append('INBOX', m);
  await mailbox.waitListed(mails);

  const t = tally(page);
  await page.goto('/mail');
  await expect(row(page, 'Sujet 01')).toBeVisible();
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(4_000);
  result.open = t.take();

  await page.waitForTimeout(IDLE_MS);
  result.idle = { ms: IDLE_MS, ...t.take() };

  await row(page, 'Sujet 03').getByRole('link').click();
  await expect(
    page.getByRole('region', { name: 'Lecture' }).getByRole('heading', { name: 'Sujet 03' }),
  ).toBeVisible();
  await page.waitForTimeout(4_000);
  result.openMail = t.take();

  await row(page, 'Sujet 04').getByRole('link').click();
  await expect(
    page.getByRole('region', { name: 'Lecture' }).getByRole('heading', { name: 'Sujet 04' }),
  ).toBeVisible();
  await page.waitForTimeout(4_000);
  result.openNextMail = t.take();

  const r = row(page, 'Sujet 06');
  await r.hover();
  // The hover actions of the row sit over the star: click through the DOM.
  await r.getByRole('button', { name: 'Suivre ce mail' }).evaluate((el) => (el as HTMLElement).click());
  await page.waitForTimeout(4_000);
  result.star = t.take();

  const sent = page
    .getByRole('navigation', { name: 'Boîtes aux lettres' })
    .getByRole('link', { name: /^(Envoyés|Sent)/ })
    .first();
  await sent.click();
  await page.waitForTimeout(3_000);
  result.folder = t.take();
  await page.goto(`/mail/${mailbox.accountId}/INBOX`);
  await expect(row(page, 'Sujet 01')).toBeVisible();
  await page.waitForTimeout(2_000);
  t.take();

  const fresh = mailbox.mail({ subject: 'Arrivé en direct', text: 'live' });
  await mailbox.append('INBOX', fresh);
  await expect(row(page, fresh.subject)).toBeVisible({ timeout: 20_000 });
  await page.waitForTimeout(4_000);
  result.arrival = t.take();

  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, `${label}.json`), `${JSON.stringify(result, null, 2)}\n`);
});
