// The foot of the left column: the bell with its dot and popover, the name and « par Plimail » on the second row, the profile
// menu against the context menu of the mails, and the « À venir » setting. Dark and light, axe on each.
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { expect, type Locator, type Page, test } from '@playwright/test';

const require = createRequire(import.meta.url);
const outDir = join(import.meta.dirname, '..', 'test-results', 'shell-bar');
const NOW = new Date('2026-11-30T09:00:00+01:00');

async function trouble(page: Page) {
  await page.addInitScript(() => {
    (window as unknown as { __mockSync: string }).__mockSync = 'trouble';
  });
  await page.clock.setFixedTime(NOW);
}

async function violations(page: Page) {
  await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
  return page.evaluate(async () => {
    const axe = (window as unknown as { axe: { run: (c: Document) => Promise<{ violations: unknown[] }> } })
      .axe;
    return (await axe.run(document)).violations;
  });
}

async function openMail(page: Page, theme: 'dark' | 'light') {
  await trouble(page);
  if (theme === 'light') {
    await page.goto('/settings/general');
    await page.getByText('Clair', { exact: true }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page
      .getByRole('navigation', { name: 'Applications' })
      .getByRole('link', { name: 'Courrier' })
      .click();
  } else {
    await page.goto('/mail');
  }
  await expect(page.getByRole('button', { name: /^Noé ?Profil et réglages$/ })).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
}

const style = (l: Locator, props: string[]) =>
  l.evaluate((el, ps) => {
    const cs = getComputedStyle(el);
    return Object.fromEntries(ps.map((p) => [p, cs.getPropertyValue(p)]));
  }, props);

const MENU_PROPS = ['border-top-left-radius', 'background-color', 'border-top-color', 'padding-top'];
const ITEM_PROPS = [
  'font-size',
  'font-family',
  'font-weight',
  'padding-top',
  'padding-left',
  'border-top-left-radius',
  'gap',
];

for (const theme of ['dark', 'light'] as const) {
  test.describe(theme, () => {
    test.beforeEach(() => mkdirSync(outDir, { recursive: true }));

    test('the bell sits in the bottom bar between the name and Mail, with a dot, and opens a popover on it', async ({
      page,
    }) => {
      await openMail(page, theme);
      const bell = page.getByRole('button', { name: /^Notifications ?, 4 non lues$/ });
      const profile = page.getByRole('button', { name: /^Noé ?Profil et réglages$/ });
      const mail = page
        .getByRole('navigation', { name: 'Applications' })
        .getByRole('link', { name: 'Courrier' });
      const [pb, bb, mb] = await Promise.all([profile.boundingBox(), bell.boundingBox(), mail.boundingBox()]);
      expect(pb && bb && mb).toBeTruthy();
      // The bar settles once the webfont is in: wait for it rather than read the boxes mid-layout.
      await expect
        .poll(async () => ((await profile.boundingBox())?.x ?? 0) + ((await profile.boundingBox())?.width ?? 0))
        .toBeLessThanOrEqual((await bell.boundingBox())?.x ?? 0);
      expect((bb?.x ?? 0) + (bb?.width ?? 0)).toBeLessThanOrEqual(mb?.x ?? 0);
      await expect(bell.locator('[data-unread-dot]')).toBeVisible();
      // Nothing under the « À venir » tile any more.
      await expect(
        page.getByRole('region', { name: 'À venir' }).getByRole('button', { name: /Notifications/ }),
      ).toHaveCount(0);

      await bell.click();
      const dialog = page.getByRole('dialog', { name: 'Notifications' });
      await expect(dialog.getByText('Gmail : Mot de passe refusé')).toBeVisible();
      const [db, bb2] = await Promise.all([dialog.boundingBox(), bell.boundingBox()]);
      expect((db?.y ?? 0) + (db?.height ?? 0)).toBeLessThanOrEqual((bb2?.y ?? 0) + 1);
      const centre = (db?.x ?? 0) + (db?.width ?? 0) / 2;
      expect(Math.abs(centre - ((bb2?.x ?? 0) + (bb2?.width ?? 0) / 2))).toBeLessThan((db?.width ?? 0) / 2);
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: join(outDir, `bell-${theme}.png`) });
      expect(await violations(page)).toEqual([]);
    });

    test('« par Plimail » is small, muted, and a link', async ({ page }) => {
      await openMail(page, theme);
      const by = page.getByRole('link', { name: 'par Plimail' });
      await expect(by).toHaveText('par Plimail');
      await expect(by).toHaveAttribute('href', 'https://plimail.example.com');
      expect((await style(by, ['font-size']))['font-size']).toBe('12px');
      const barBox = await by.locator('xpath=../..').boundingBox();
      // The name has no room beside the bell and the apps: it reads in full on the second row, before the credit.
      const name = page.locator('[class*="_name_"]').first();
      await expect(name).toHaveText('Noé');
      expect(await name.evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true);
      const [nb, bb] = await Promise.all([name.boundingBox(), by.boundingBox()]);
      expect((bb?.x ?? 0) + 1).toBeGreaterThanOrEqual((nb?.x ?? 0) + (nb?.width ?? 0));
      expect(Math.abs((bb?.y ?? 0) - (nb?.y ?? 0))).toBeLessThanOrEqual(2);
      expect(bb?.y ?? 0).toBeGreaterThanOrEqual(barBox?.y ?? 0);
      expect((bb?.y ?? 0) + (bb?.height ?? 0)).toBeLessThanOrEqual((barBox?.y ?? 0) + (barBox?.height ?? 0));
      await page.screenshot({
        path: join(outDir, `bar-${theme}.png`),
        clip: { x: 0, y: 800, width: 330, height: 100 },
      });
      expect(await violations(page)).toEqual([]);
    });

    test('the profile menu has the type, density and radius of the mail context menu', async ({ page }) => {
      await openMail(page, theme);
      await page.locator('[data-row]').first().click({ button: 'right' });
      const mailMenu = page.getByRole('menu').first();
      await expect(mailMenu).toBeVisible();
      const mailPopover = page.locator('[data-placement]').first();
      const mailItem = mailMenu.getByRole('menuitem').first();
      const mailStyle = {
        popover: await style(mailPopover, MENU_PROPS),
        item: await style(mailItem, ITEM_PROPS),
      };
      await page.keyboard.press('Escape');
      await expect(page.getByRole('menu')).toHaveCount(0);

      await page.getByRole('button', { name: /^Noé ?Profil et réglages$/ }).click();
      const menu = page.getByRole('menu');
      await expect(menu).toBeVisible();
      const popover = page.locator('[data-placement]').first();
      const item = menu.getByRole('menuitem', { name: 'Réglages' });
      expect(await style(popover, MENU_PROPS)).toEqual(mailStyle.popover);
      expect(await style(item, ITEM_PROPS)).toEqual(mailStyle.item);
      await page.screenshot({ path: join(outDir, `profile-menu-${theme}.png`) });
      expect(await violations(page)).toEqual([]);
    });
  });
}

test.describe('motion', () => {
  test.use({ reducedMotion: 'no-preference' });
  test('the dot pulses', async ({ page }) => {
    await openMail(page, 'dark');
    const dot = page.getByRole('button', { name: /^Notifications/ }).locator('[data-unread-dot]');
    expect((await style(dot, ['animation-name']))['animation-name']).toMatch(/bell-pulse/);
  });
});

test.describe('reduced motion', () => {
  test.use({ reducedMotion: 'reduce' });
  test('the dot stays still', async ({ page }) => {
    await openMail(page, 'dark');
    const dot = page.getByRole('button', { name: /^Notifications/ }).locator('[data-unread-dot]');
    await expect(dot).toBeVisible();
    expect((await style(dot, ['animation-name']))['animation-name']).toBe('none');
  });
});

test('no dot when nothing is unread', async ({ page }) => {
  await page.addInitScript(() => {
    (window as unknown as { __mockSync: string }).__mockSync = 'calm';
  });
  await page.goto('/mail');
  const bell = page.getByRole('button', { name: 'Notifications', exact: true });
  await expect(bell).toBeVisible();
  await expect(bell.locator('[data-unread-dot]')).toHaveCount(0);
});

test('the « À venir » tile is on, and Réglages > Agenda turns it off', async ({ page }) => {
  await page.clock.setFixedTime(NOW);
  await page.goto('/mail');
  await expect(page.getByRole('region', { name: 'À venir' })).toBeVisible();
  await page.goto('/settings/calendar');
  const toggle = page.getByRole('switch', { name: 'Afficher « À venir »' });
  await expect(toggle).toBeChecked();
  await expect(page.getByRole('combobox', { name: 'Agenda de « À venir »' })).toBeVisible();
  await toggle.click({ force: true });
  await expect(toggle).not.toBeChecked();
  await page.keyboard.press('Escape');
  await page
    .getByRole('navigation', { name: 'Applications' })
    .getByRole('link', { name: 'Courrier' })
    .click();
  await expect(page.getByRole('button', { name: /^Noé ?Profil et réglages$/ })).toBeVisible();
  await expect(page.getByRole('region', { name: 'À venir' })).toHaveCount(0);
});

test('« À venir » hides itself from its own menu', async ({ page }) => {
  await page.clock.setFixedTime(NOW);
  await page.goto('/mail');
  const region = page.getByRole('region', { name: 'À venir' });
  await region.getByRole('button', { name: 'Agendas de la tuile « À venir »' }).click();
  await expect(page.getByRole('menuitemradio', { name: 'Tous les agendas' })).toBeVisible();
  await page.getByRole('menuitemradio', { name: 'Masquer' }).click();
  await expect(region).toHaveCount(0);
});
