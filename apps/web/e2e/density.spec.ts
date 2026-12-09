// Réglages > Général > Densité spaces the whole app, not only the mail list: the sidebar, the mail list, the
// settings rows, the tasks, the contacts and the agenda's controls each get tighter in Compacte and looser in
// Aérée. The density is picked in Réglages like a user does, then the router moves without a reload (the mock
// server keeps the preference only while the page lives).
import { expect, type Page, test } from '@playwright/test';

const NOW = new Date('2026-11-30T12:00:00+01:00');

type Density = 'compact' | 'normal' | 'airy';
const label: Record<Density, string> = { compact: 'Compacte', normal: 'Normale', airy: 'Aérée' };

async function go(page: Page, path: string) {
  await page.evaluate((to) => {
    history.pushState({}, '', to);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }, path);
}

/** The height of the nearest element around `text` that matches `closest`. */
async function height(page: Page, text: string, closest: string) {
  const el = page.getByText(text, { exact: true }).first();
  await expect(el).toBeVisible();
  return el.evaluate((node, sel) => {
    const box = node.closest(sel);
    if (!box) throw new Error(`no ${sel} around the text`);
    return box.getBoundingClientRect().height;
  }, closest);
}

async function measure(page: Page, density: Density) {
  await page.clock.setFixedTime(NOW);
  await page.goto('/settings/general');
  await page.getByText(label[density], { exact: true }).last().click();
  await expect(page.locator('html')).toHaveAttribute('data-density', density);
  await page.waitForLoadState('networkidle');
  const settingsRow = await page
    .getByRole('group', { name: 'Thème' })
    .evaluate((fieldset) => fieldset.parentElement?.getBoundingClientRect().height ?? 0);
  const settingsNav = await height(page, 'Courrier', 'a');

  await go(page, '/mail');
  await expect(page.getByRole('region', { name: 'Liste des mails' })).toBeVisible();
  const folder = await height(page, 'Réception', 'a');
  const mailRow = await height(page, 'Banque Raiffeisen', '[data-row]');

  await go(page, '/tasks');
  const task = await height(page, 'Payer la facture Swisscom', '[role="row"]');

  await go(page, '/contacts');
  const contact = await height(page, 'Léa Dubois', 'a');

  await go(page, '/calendar?week=2026-11-30');
  const today = await height(page, "Aujourd'hui", 'button');

  return { settingsRow, settingsNav, folder, mailRow, task, contact, today };
}

test('the density spaces every screen, not only the mail list', async ({ page }) => {
  const compact = await measure(page, 'compact');
  const normal = await measure(page, 'normal');
  const airy = await measure(page, 'airy');
  for (const key of Object.keys(normal) as (keyof typeof normal)[]) {
    expect(compact[key], `${key}: compact below normal`).toBeLessThan(normal[key]);
    expect(normal[key], `${key}: normal below airy`).toBeLessThan(airy[key]);
  }
});
