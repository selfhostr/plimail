// The rail at the far left: the bell with its dot and popover, the round avatar, the profile menu against
// the context menu of the mails, and the « À venir » setting. Dark and light, axe on each.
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

// The profile menu is laid out as its mockup (34 px rows, a head with the photo): it shares the surface, the type
// and the radius of the mail menus, not their density.
const ITEM_PROPS = ['font-size', 'font-family', 'font-weight', 'border-top-left-radius'];
const SURFACE_PROPS = ['border-top-left-radius', 'background-color', 'border-top-color'];

for (const theme of ['dark', 'light'] as const) {
  test.describe(theme, () => {
    test.beforeEach(() => mkdirSync(outDir, { recursive: true }));

    test('the bell sits in the rail above the assistant and the avatar, with a dot, and opens a popover to its right', async ({
      page,
    }) => {
      await openMail(page, theme);
      const rail = page.getByRole('navigation', { name: 'Applications' });
      const bell = page.getByRole('button', { name: /^Notifications ?, 4 non lues$/ });
      const assistant = rail.getByRole('button', { name: 'Assistant' });
      const profile = page.getByRole('button', { name: /^Noé ?Profil et réglages$/ });
      // The rail settles once the webfont is in: wait for it rather than read the boxes mid-layout.
      const gaps = async () => {
        const [bb, ab, pb] = await Promise.all([
          bell.boundingBox(),
          assistant.boundingBox(),
          profile.boundingBox(),
        ]);
        if (!(bb && ab && pb)) return [Number.NaN, Number.NaN];
        return [ab.y - (bb.y + bb.height), pb.y - (ab.y + ab.height)];
      };
      await expect.poll(async () => (await gaps()).map((g) => g >= 0)).toEqual([true, true]);
      await expect(bell.locator('[data-unread-dot]')).toBeVisible();
      // Nothing under the « À venir » tile any more.
      await expect(
        page.getByRole('region', { name: 'À venir' }).getByRole('button', { name: /Notifications/ }),
      ).toHaveCount(0);

      await bell.click();
      const dialog = page.getByRole('dialog', { name: 'Notifications' });
      await expect(dialog.getByText('Gmail : Mot de passe refusé')).toBeVisible();
      const [db, bb2] = await Promise.all([dialog.boundingBox(), bell.boundingBox()]);
      // To the right of the bell, its bottom edge on the bell's.
      expect(db?.x ?? 0).toBeGreaterThanOrEqual((bb2?.x ?? 0) + (bb2?.width ?? 0));
      expect(Math.abs((db?.y ?? 0) + (db?.height ?? 0) - ((bb2?.y ?? 0) + (bb2?.height ?? 0)))).toBeLessThan(
        2,
      );
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: join(outDir, `bell-${theme}.png`) });
      expect(await violations(page)).toEqual([]);
    });

    test('the rail with a notification: the bell, the assistant and the avatar at its foot', async ({
      page,
    }) => {
      await openMail(page, theme);
      await expect(page.getByRole('button', { name: /^Notifications ?, 4 non lues$/ })).toBeVisible();
      await page.screenshot({
        path: join(outDir, `rail-${theme}.png`),
        clip: { x: 0, y: 640, width: 120, height: 260 },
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
        popover: await style(mailPopover, SURFACE_PROPS),
        item: await style(mailItem, ITEM_PROPS),
      };
      await page.keyboard.press('Escape');
      await expect(page.getByRole('menu')).toHaveCount(0);

      await page.getByRole('button', { name: /^Noé ?Profil et réglages$/ }).click();
      const menu = page.getByRole('menu');
      await expect(menu).toBeVisible();
      const popover = page.locator('[data-placement]').first();
      const item = menu.getByRole('menuitem', { name: 'Réglages' });
      expect(await style(popover, SURFACE_PROPS)).toEqual(mailStyle.popover);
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

for (const theme of ['dark', 'light'] as const) {
  test(`no notification, no bell, ${theme}`, async ({ page }) => {
    await page.addInitScript(() => {
      (window as unknown as { __mockSync: string }).__mockSync = 'calm';
    });
    await page.goto('/mail');
    if (theme === 'light') {
      await page.goto('/settings/general');
      await page.getByText('Clair', { exact: true }).click();
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
      await page.keyboard.press('Escape');
      await page
        .getByRole('navigation', { name: 'Applications' })
        .getByRole('link', { name: 'Courrier' })
        .click();
    }
    await expect(page.getByRole('button', { name: /^Noé ?Profil et réglages$/ })).toBeVisible();
    await expect(page.getByRole('button', { name: /^Notifications/ })).toHaveCount(0);
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({
      path: join(outDir, `rail-no-notification-${theme}.png`),
      clip: { x: 0, y: 700, width: 120, height: 200 },
    });
  });
}

test('the rail is 56 px wide at the far left, with the round avatar alone and no name beside it', async ({
  page,
}) => {
  await page.addInitScript(() => {
    (window as unknown as { __mockSync: string }).__mockSync = 'calm';
  });
  await page.goto('/mail');
  const rail = page.getByRole('navigation', { name: 'Applications' });
  await expect(rail).toBeVisible();
  const box = await rail.boundingBox();
  expect(box).toMatchObject({ x: 0, y: 0, width: 56, height: 900 });
  const avatar = page.getByRole('button', { name: /^Noé ?Profil et réglages$/ });
  const ab = await avatar.boundingBox();
  expect(ab?.width).toBe(30);
  expect(ab?.height).toBe(30);
  expect(
    await avatar.evaluate((e) => getComputedStyle(e.firstElementChild?.nextElementSibling ?? e).borderRadius),
  ).toBe('50%');
  await expect(rail.getByText('Noé', { exact: true })).toHaveCount(0);
});

test('a notification brings the bell', async ({ page }) => {
  await trouble(page);
  await page.goto('/mail');
  await expect(page.getByRole('button', { name: /^Notifications ?, 4 non lues$/ })).toBeVisible();
});

test('the « À venir » tile is on, and Réglages > Agenda turns it off', async ({ page }) => {
  await page.clock.setFixedTime(NOW);
  await page.goto('/mail');
  await expect(page.getByRole('region', { name: 'À venir' })).toBeVisible();
  await page.goto('/settings/calendar');
  const choice = page.getByRole('combobox', { name: '« À venir » dans le Courrier' });
  await expect(choice.locator('option:checked')).toHaveText('Tous les agendas');
  await choice.selectOption({ label: 'Masqué' });
  await expect(choice.locator('option:checked')).toHaveText('Masqué');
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

test('an icon of the rail names itself in a tooltip to its right, on hover and on keyboard focus', async ({
  page,
}) => {
  await page.goto('/mail');
  const rail = page.getByRole('navigation', { name: 'Applications' });
  const tip = page.getByRole('tooltip');
  // The app is up when the rail has its unread count: a pointer that enters an icon before that is not seen by the
  // tooltip (measured: no tooltip in 2 to 4 runs out of 8, none out of 18 once the page was idle).
  await expect(rail.getByRole('link', { name: /^Courrier, \d+ messages? non lus?$/ })).toBeVisible();
  await page.waitForLoadState('networkidle');
  // react-aria opens a tooltip on a hover that follows a real pointer move: a pointer that appears over the icon
  // with no move before it (as Playwright's first hover does) is not one.
  await page.mouse.move(900, 400);
  for (const [target, name] of [
    [rail.getByRole('link', { name: 'Agenda' }), 'Agenda'],
    [rail.getByRole('button', { name: 'Assistant' }), 'Assistant'],
  ] as const) {
    await target.hover();
    await expect(tip).toHaveText(name);
    const [tb, ab] = await Promise.all([tip.boundingBox(), target.boundingBox()]);
    // To the right of the icon, on its middle line, and not cut off.
    expect(tb?.x ?? 0).toBeGreaterThanOrEqual((ab?.x ?? 0) + (ab?.width ?? 0));
    expect(
      Math.abs((tb?.y ?? 0) + (tb?.height ?? 0) / 2 - ((ab?.y ?? 0) + (ab?.height ?? 0) / 2)),
    ).toBeLessThan(2);
    await page.mouse.move(900, 400);
    await expect(tip).toHaveCount(0);
  }
  // The keyboard: the skip link, then the first icon of the rail.
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await expect(rail.getByRole('link', { name: 'Courrier' })).toBeFocused();
  await expect(tip).toHaveText('Courrier');
});
