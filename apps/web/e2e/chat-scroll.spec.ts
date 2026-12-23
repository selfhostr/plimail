import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';

const out = process.env.SHOTS_DIR ?? join(import.meta.dirname, '..', 'test-results', 'zz');
mkdirSync(out, { recursive: true });

async function boot(page: Page, light: boolean) {
  await page.clock.setFixedTime(new Date('2026-12-17T10:00:00+01:00'));
  await page.addInitScript((l) => {
    if (l) {
      localStorage.setItem('plimail.mock.theme', 'light');
      localStorage.setItem('plimail.theme', 'light');
    }
  }, light);
  await page.goto('/chat');
  await expect(page.getByRole('searchbox', { name: 'Rechercher', exact: true })).toBeVisible();
}

const post = (page: Page, id: string, body: object) =>
  page.evaluate(
    async ([i, b]) => {
      await fetch(`/api/chat/conversations/${i}/messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(b),
      });
    },
    [id, body] as const,
  );

for (const theme of ['dark', 'light'] as const) {
  test(`chat scroll: order, arrow and return, ${theme}`, async ({ page }) => {
    test.setTimeout(120_000);
    await boot(page, theme === 'light');
    await page.getByRole('button', { name: 'Nouveau' }).click();
    await page.getByRole('menuitem', { name: 'Nouvelle équipe' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Nom de l’équipe').fill('chantiers');
    await dialog.getByRole('checkbox', { name: 'Salon de posts' }).check();
    await dialog.getByRole('button', { name: 'Créer' }).click();
    await expect(dialog).toBeHidden();
    const id = await page.evaluate(async () => {
      const l = await fetch('/api/chat/conversations').then((r) => r.json());
      return (l.conversations as { id: string; name: string }[]).find((c) => c.name === 'chantiers')
        ?.id as string;
    });
    for (let i = 1; i <= 30; i++) {
      await page.clock.setFixedTime(new Date(Date.parse('2026-12-17T08:00:00+01:00') + i * 60_000));
      await post(page, id, {
        title: `Chantier ${i}`,
        text: `Détail du chantier numéro ${i}, ligne un.\nLigne deux du chantier ${i}.`,
      });
    }
    await page.clock.setFixedTime(new Date('2026-12-17T10:00:00+01:00'));
    const goto = async (name: string) => {
      await page.getByText(name, { exact: true }).first().click();
    };
    await goto('général');
    await goto('chantiers');
    const list = page.getByRole('list', { name: 'Posts' });
    await expect(list.getByRole('button', { name: /^Chantier 30/ })).toBeVisible();
    await page.waitForTimeout(500);
    await page.screenshot({ path: join(out, `first-${theme}.png`) });
    await expect(list.getByRole('button', { name: /^Chantier 30/ })).toBeInViewport();
    // newest at the bottom
    const order = await list
      .getByRole('button', { name: /^Chantier \d+/ })
      .evaluateAll((els) => els.map((e) => (e.getAttribute('aria-label') ?? '').split(',')[0]));
    expect(order[0]).toBe('Chantier 1');
    expect(order.at(-1)).toBe('Chantier 30');
    await page.mouse.move(0, 899);
    await page.screenshot({ path: join(out, `posts-bottom-${theme}.png`) });
    const arrow = page.getByRole('button', { name: 'Revenir au dernier post' });
    await expect(arrow).toHaveCount(0);
    // go up
    await list.getByRole('button', { name: /^Chantier 12/ }).scrollIntoViewIfNeeded();
    await page.mouse.move(700, 400);
    await page.mouse.wheel(0, -300);
    await expect(arrow).toBeVisible();
    await page.mouse.move(0, 899);
    await page.screenshot({ path: join(out, `posts-up-${theme}.png`) });
    // elsewhere and back: same post at the same place
    const row = list.getByRole('button', { name: /^Chantier 12/ });
    const before = await row.boundingBox();
    await goto('général');
    await goto('chantiers');
    await expect(row).toBeInViewport();
    const after = await row.boundingBox();
    expect(Math.abs((after?.y ?? 0) - (before?.y ?? 0))).toBeLessThan(40);
    // the arrow is there as soon as the view is back, before any scroll
    await expect(arrow).toBeVisible();
    // the arrow returns to the newest
    await arrow.click();
    await expect(list.getByRole('button', { name: /^Chantier 30/ })).toBeInViewport();
    await expect(arrow).toHaveCount(0, { timeout: 5000 });
  });
}
