// The "Reconnexion…" banner at 1440×900 with the socket down (the mock closes every /ws connection), and an
// axe pass with it shown. No mockup draws it: the capture is for review, not compared.
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';

const require = createRequire(import.meta.url);
const outDir = join(import.meta.dirname, '..', 'test-results', 'visual');

test('the banner shows once the socket has been down for 5 s, and axe finds no violation', async ({
  page,
}) => {
  await page.addInitScript(() => {
    (window as unknown as { __mockWsDown: boolean }).__mockWsDown = true;
  });
  await page.clock.install({ time: new Date('2026-11-30T09:00:00+01:00') });
  await page.goto('/mail');
  await expect(page.getByRole('link', { name: 'Réception 3 non lus' })).toBeVisible();
  const banner = page.getByRole('status').filter({ hasText: 'Reconnexion…' });
  await expect(banner).toBeHidden();
  await expect(banner).toBeVisible({ timeout: 10_000 });
  await expect(banner).toContainText('Dernière synchro');

  mkdirSync(outDir, { recursive: true });
  await page.screenshot({ path: join(outDir, 'reconnecting-full.png') });
  await banner.screenshot({ path: join(outDir, 'reconnecting-banner.png') });

  await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
  const violations = await page.evaluate(async () => {
    const axe = (window as unknown as { axe: { run: (ctx: Document) => Promise<{ violations: unknown[] }> } })
      .axe;
    return (await axe.run(document)).violations;
  });
  expect(violations).toEqual([]);
});
