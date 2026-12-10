// The dark theme, screen by screen, with the menus and dialogs open: no text under 4.5:1 and no icon under 3:1,
// measured on what is painted (contrast.ts), which catches what axe cannot (translucent layers, SVG icons).
import { expect, type Page, test } from '@playwright/test';
import { scanContrast } from './contrast.ts';
import { screens } from './deadButtons.screens.ts';

async function settle(page: Page) {
  await page.evaluate(() => document.fonts.ready);
  await page
    .locator('[role="status"][aria-label="Chargement…"]')
    .first()
    .waitFor({ state: 'detached', timeout: 5000 })
    .catch(() => {});
  await page.waitForTimeout(300);
}

const press = (name: string) => async (p: Page) => {
  await p.getByRole('button', { name }).first().click();
  await p.locator('[role="dialog"], [role="menu"], [role="alertdialog"]').first().waitFor();
};

const states = new Map<string, { name: string; url: string; prepare?: (p: Page) => Promise<void> }>();
// The reply menu button of the dead-button list is not in this build's reading pane.
for (const s of screens.filter((x) => x.name !== 'Menu Répondre'))
  states.set(`${s.url}|${s.prepare ? s.name : ''}`, s);
for (const o of [
  { name: 'Nouvel événement (formulaire)', url: '/calendar', prepare: press('Nouvel événement') },
  { name: 'Menu du profil', url: '/mail', prepare: press('Profil et réglages') },
  { name: 'Nouvelle liste de tâches', url: '/tasks', prepare: press('Nouvelle liste') },
]) {
  states.set(o.name, o);
}

test.describe.configure({ mode: 'parallel' });

for (const s of states.values()) {
  test(`contraste, sombre : ${s.name}`, async ({ page }) => {
    await page.goto(s.url);
    await settle(page);
    if (s.prepare) await s.prepare(page);
    await settle(page);
    let found = await scanContrast(page);
    // A control enabled by data that lands during the scan keeps its disabled opacity for a frame or two (seen on
    // « Nouvelle liste » of Tâches): only what is still painted a moment later is a finding.
    if (found.length > 0) {
      await page.waitForTimeout(500);
      found = await scanContrast(page);
    }
    if (process.env.DARK_SHOTS)
      await page.screenshot({ path: `test-results/dark/${s.name.replace(/\W+/g, '-')}.png` });
    expect(found.map((f) => `${f.kind} ${f.ratio} ${f.el} "${f.text}" ${f.fg} on ${f.bg}`)).toEqual([]);
  });
}
