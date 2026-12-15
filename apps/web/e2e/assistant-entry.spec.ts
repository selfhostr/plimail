// The assistant has one way in: the Assistant button at the foot of the left column (and Ctrl/⌘ J). None in the
// search bar, none in the reader; from Écrire it docks beside the window.
import { expect, type Locator, type Page, test } from '@playwright/test';

async function box(l: Locator) {
  const b = await l.boundingBox();
  if (!b) throw new Error('no box');
  return b;
}

const THREAD = '00000000-0000-4000-8000-000000007001';
const sidebarButton = (page: Page) => page.locator('aside').getByRole('button', { name: /^Assistant/ });

test('no assistant chat button in the search bar or the reader: the reader keeps its AI actions menu', async ({
  page,
}) => {
  await page.goto(`/mail?m=${THREAD}`);
  await expect(page.frameLocator('iframe[title="Contenu du mail"]').locator('body')).not.toBeEmpty();
  await expect(page.getByRole('searchbox', { name: /Rechercher/ })).toBeVisible();
  await expect(page.getByRole('button', { name: "Chercher avec l'IA" })).toHaveCount(0);
  // The reader's button opens the actions on this mail, not the conversation.
  const reader = page.getByRole('region', { name: 'Lecture' });
  await reader.getByRole('button', { name: 'Assistant IA' }).click();
  await expect(page.getByRole('menuitem', { name: /Demander à l'assistant/ })).toHaveCount(0);
  await expect(page.getByRole('menuitem')).toHaveCount(5);
});

test('the sidebar button sits just above the profile and opens the assistant, as does Ctrl J', async ({
  page,
}) => {
  await page.goto('/mail');
  const button = sidebarButton(page);
  const profile = page.getByRole('button', { name: /Profil et réglages/ });
  await expect(button).toBeVisible();
  await expect(button).toContainText('Assistant');
  const b = await box(button);
  const p = await box(profile);
  expect(b.y + b.height).toBeLessThanOrEqual(p.y + 1);
  expect(p.y - (b.y + b.height)).toBeLessThan(40);
  // the same row style as the other items of the column
  const item = await box(page.locator('aside nav a').first());
  expect(Math.abs(b.height - item.height)).toBeLessThanOrEqual(1);
  const dock = page.getByRole('region', { name: 'Assistant' });
  await button.click();
  await expect(dock).toBeVisible();
  await expect(button).toHaveAttribute('aria-expanded', 'true');
  await button.click();
  await expect(dock).toHaveCount(0);
  await page.keyboard.press('Control+j');
  await expect(dock).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dock).toHaveCount(0);
});

test('with Écrire open, the sidebar button docks the assistant beside the compose window', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/mail');
  await page.getByRole('button', { name: 'Écrire', exact: true }).click();
  const win = page.getByRole('dialog', { name: "Fenêtre d'écriture" });
  await expect(win).toBeVisible();
  await sidebarButton(page).click();
  const dock = page.locator('#assistant-dock');
  await expect(dock).toBeVisible();
  await expect
    .poll(async () => {
      const w = await box(win);
      const d = await box(dock);
      const nextTo = Math.abs(d.x - (w.x + w.width)) <= 1 || Math.abs(d.x + d.width - w.x) <= 1;
      return nextTo && Math.abs(d.y - w.y) <= 1;
    })
    .toBe(true);
  // the menu of the AI icon keeps its rewrites and its way to the assistant
  await win.getByRole('button', { name: 'Assistant IA' }).click();
  const items = page.getByRole('dialog', { name: 'Assistant IA' }).getByRole('menuitem');
  await expect(items).toHaveCount(4);
  await expect(items.first()).toContainText("Demander à l'assistant");
});
