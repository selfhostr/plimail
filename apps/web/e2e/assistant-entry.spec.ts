// The assistant has one way in: the Assistant button at the foot of the rail (and Ctrl/⌘ J). None in the
// search bar, none in the reader; from Écrire it docks beside the window.
import { expect, type Locator, type Page, test } from '@playwright/test';

async function box(l: Locator) {
  const b = await l.boundingBox();
  if (!b) throw new Error('no box');
  return b;
}

const THREAD = '00000000-0000-4000-8000-000000007001';
const railButton = (page: Page) =>
  page.getByRole('navigation', { name: 'Applications' }).getByRole('button', { name: /^Assistant/ });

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

test('the assistant button sits under the apps in the rail, above the avatar, in Courrier, Agenda and Contacts, and opens it', async ({
  page,
}) => {
  for (const path of ['/calendar', '/contacts']) {
    await page.goto(path);
    await expect(railButton(page)).toBeVisible();
  }
  await page.goto('/mail');
  const button = railButton(page);
  const calendar = page
    .getByRole('navigation', { name: 'Applications' })
    .getByRole('link', { name: 'Agenda' });
  const profile = page.getByRole('button', { name: /Profil et réglages/ });
  await expect(button).toBeVisible();
  const b = await box(button);
  const c = await box(calendar);
  const p = await box(profile);
  // The same 40 px as the apps, on their axis, under them and above the avatar; the column has none.
  expect(Math.abs(b.x - c.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(b.width - c.width)).toBeLessThanOrEqual(1);
  expect(b.y).toBeGreaterThanOrEqual(c.y + c.height);
  expect(p.y).toBeGreaterThanOrEqual(b.y + b.height);
  await expect(page.locator('aside').getByRole('button', { name: /^Assistant/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Assistant/ })).toHaveCount(1);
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
  await railButton(page).click();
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
