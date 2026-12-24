// The settings as a page of the app: the rail beside them, their own column, two columns of groups where there is room,
// the ways out (the arrow, Échap, the browser's own) and where the keyboard goes. Mock server.
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import { settingsPage } from './settingsPage.ts';

const require = createRequire(import.meta.url);
const outDir = join(import.meta.dirname, '..', 'test-results', 'settings-page');

async function violations(page: Page) {
  await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
  return page.evaluate(async () => {
    const axe = (window as unknown as { axe: { run: (c: Document) => Promise<{ violations: unknown[] }> } })
      .axe;
    return (await axe.run(document)).violations;
  });
}

/** Every address under /settings the navigation leads to. */
const PAGES = [
  'general',
  'notifications',
  'accounts',
  'mail',
  'calendar',
  'security',
  'security/journal',
  'ai',
  'system',
  'admin/users',
  'admin/signup',
  'admin/chat',
  'admin/services',
  'admin/email',
  'admin/bots',
  'admin/health',
  'admin/backup',
  'admin/audit',
];

for (const theme of ['dark', 'light'] as const) {
  test(`${theme}: the whole app but the rail, the whole navigation in sight`, async ({ page }) => {
    mkdirSync(outDir, { recursive: true });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript((t) => localStorage.setItem('plimail.theme', t), theme);
    await page.goto('/settings/general');
    const settings = settingsPage(page, 'Général');
    await expect(settings).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    const rail = await page.locator('[data-rail]').boundingBox();
    const box = await settings.boundingBox();
    expect(box).toEqual({ x: rail?.width, y: 0, width: 1440 - (rail?.width ?? 0), height: 900 });
    const nav = settings.getByRole('navigation', { name: 'Sections des réglages' });
    // The eight sections, then the Administration group (the mock signs in an admin), none to scroll to.
    await expect(nav.locator('a:not([role="group"] a)')).toHaveCount(8);
    const admin = nav.getByRole('group', { name: 'Administration' }).getByRole('link');
    await expect(admin).toHaveCount(9);
    expect(await nav.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(0);
    await expect(nav.getByRole('link', { name: 'Général' })).toHaveAttribute('aria-current', 'page');
    await page.waitForLoadState('networkidle');
    await page.screenshot({ path: join(outDir, `general-${theme}.png`) });
    expect(await violations(page)).toEqual([]);
  });
}

/** What is laid out of a page, in pixels: its groups with their cards, its rows, its fields, the table of switches. */
const measure = (page: Page) =>
  page.evaluate(() => {
    const content = document.querySelector('[data-settings-content]') as HTMLElement;
    const at = (el: Element) => {
      const r = el.getBoundingClientRect();
      return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height };
    };
    const inList = (el: Element) => !!el.closest('ul');
    const groups = [...content.querySelectorAll('[data-groups] > section')].map((el) => ({
      name: el.getAttribute('data-setting') ?? '',
      head: at(el),
      card: at(el.lastElementChild as Element),
      wide: el.parentElement ? Math.abs(at(el).width - at(el.parentElement).width) < 2 : false,
    }));
    const rows = [...content.querySelectorAll<HTMLElement>('[data-groups] div[data-setting]')].map((el) => ({
      name: el.dataset.setting ?? el.textContent ?? '',
      height: at(el).height,
      lines: Math.round((el.firstElementChild?.clientHeight ?? 0) / 18),
    }));
    // The fields and the choices; two that make one setting are the width of one together.
    const fields = [
      ...content.querySelectorAll('[data-groups] :is(select, input[type="text"], input[type="password"])'),
    ]
      .filter((el) => !inList(el))
      .map((el) => at(el.closest('[class*="pair2"]') ?? el));
    const heads = [...content.querySelectorAll('table thead th')].slice(1).map(at);
    const switches = [...content.querySelectorAll('table tbody tr')]
      .map((tr) => [...tr.querySelectorAll('td [role="switch"]')].map(at))
      .filter((line) => line.length === 2);
    const cut = [...content.querySelectorAll<HTMLElement>('[data-setting] span')]
      .filter((el) => el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflow === 'hidden')
      .filter((el) => el.clientWidth > 1)
      .map((el) => el.textContent);
    const wrapped = [...content.querySelectorAll<HTMLElement>('[data-groups] div[data-setting]')]
      .filter((el) => !inList(el))
      .filter((el) => (el.querySelector('[class*="lbl"] > span')?.getBoundingClientRect().height ?? 0) > 26)
      .map((el) => el.dataset.setting);
    // The last thing a card shows has no line under it: the card may go on, empty, to the height of its neighbour.
    const ruled = [...content.querySelectorAll('[data-groups] > section')].flatMap((group) => {
      const card = group.lastElementChild as HTMLElement;
      const seen = [...card.querySelectorAll<HTMLElement>('div[data-setting], li > a, tr')].filter(
        (el) => el.getClientRects().length > 0,
      );
      const last = seen.at(-1);
      return last && Number.parseFloat(getComputedStyle(last).borderBottomWidth) > 0
        ? [group.getAttribute('data-setting')]
        : [];
    });
    return {
      past: content.scrollWidth - content.clientWidth,
      groups,
      rows,
      fields,
      heads,
      switches,
      cut,
      ruled,
      wrapped,
    };
  });

/** Rows that say more than two lines: an error of an account, how to unblock the browser. */
const LONG = 3;

for (const [width, height] of [
  [2560, 1440],
  [1920, 1080],
  [1440, 900],
] as const)
  test(`${width} px: two columns, cards that start and end together, one height of row, one width of field`, async ({
    page,
  }) => {
    test.setTimeout(240_000);
    await page.setViewportSize({ width, height });
    // What the page of the security shows at its fullest.
    await page.addInitScript(() => {
      (globalThis as { __mockStillActing?: boolean }).__mockStillActing = true;
      localStorage.setItem('plimail.mock.voiceNotes', 'Mistral AI');
    });
    for (const path of PAGES) {
      await page.goto(`/settings/${path}`);
      await page.locator('[data-settings-content]').waitFor();
      await page.waitForLoadState('networkidle');
      await expect(page.getByRole('status', { name: 'Chargement…' })).toHaveCount(0);
      if (path === 'security') {
        await expect(page.getByRole('list', { name: 'Ce qui agit encore pour vous' })).toBeVisible();
        mkdirSync(outDir, { recursive: true });
        await page.screenshot({ path: join(outDir, `security-full-${width}.png`) });
      }
      const m = await measure(page);
      expect(m.past, `${path}: wider than its page`).toBeLessThanOrEqual(0);
      expect(m.cut, `${path}: a text cut short`).toEqual([]);

      // The pages that are one table, or one list, have no groups to compare.
      if (!['admin/users', 'admin/audit', 'security/journal'].includes(path)) {
        expect(m.groups.length, `${path}: groups`).toBeGreaterThan(0);
        if (path !== 'admin/chat' && path !== 'admin/bots')
          expect(m.rows.length, `${path}: rows`).toBeGreaterThan(0);
      }
      // Followed by the buttons of its form, the last row of « Expéditeur » is ruled off from them.
      expect(
        m.ruled.filter((name) => name !== 'Expéditeur'),
        `${path}: a line under the last row`,
      ).toEqual([]);

      expect(m.wrapped, `${path}: a label on two lines`).toEqual([]);

      const near = (a: number, b: number) => Math.abs(a - b) < 1;
      const lefts = [...new Set(m.groups.filter((g) => !g.wide).map((g) => Math.round(g.head.left)))];
      expect(lefts.length, `${path}: columns`).toBeLessThanOrEqual(2);
      const [first, second] = [Math.min(...lefts), Math.max(...lefts)].map((left) =>
        m.groups.filter((g) => !g.wide && near(Math.round(g.head.left), left)),
      );
      if (lefts.length === 2 && first && second)
        for (const g of first) {
          // What is beside it: one group, or several for one that is as high as them together.
          const beside = second.filter(
            (o) => o.head.top < g.head.bottom - 1 && o.head.bottom > g.head.top + 1,
          );
          if (beside.length === 0) continue;
          const top = Math.min(...beside.map((o) => o.card.top));
          const bottom = Math.max(...beside.map((o) => o.card.bottom));
          expect(near(g.card.top, top), `${path}: ${g.name} starts at ${g.card.top}, beside ${top}`).toBe(
            true,
          );
          expect(
            near(g.card.bottom, bottom),
            `${path}: ${g.name} ends at ${g.card.bottom}, beside ${bottom}`,
          ).toBe(true);
          expect(near(g.card.width, (beside[0] as typeof g).card.width), `${path}: ${g.name}`).toBe(true);
        }

      for (const row of m.rows)
        if (row.lines < LONG) expect(row.height, `${path}: the row « ${row.name} »`).toBeCloseTo(56, 0);
      for (const f of m.fields) expect(f.width, `${path}: a field`).toBeCloseTo(220, 0);
      // One line for the left edges in each column.
      const edges = new Set(m.fields.map((f) => Math.round(f.left)));
      expect(edges.size, `${path}: the left edges of the fields ${[...edges]}`).toBeLessThanOrEqual(2);

      for (const line of m.switches)
        line.forEach((one, i) => {
          const head = m.heads[i] as typeof one;
          const text = (r: typeof one, pad: number) => (r.left + r.right - pad) / 2;
          // The last column keeps the inset of the card on its right.
          expect(text(one, 0), `${path}: a switch under its heading`).toBeCloseTo(
            text(head, i === 1 ? 8 : 0),
            0,
          );
        });
    }
  });

for (const [width, height] of [
  [1024, 720],
  [390, 844],
] as const)
  test(`${width} px: one column, nothing past the edge`, async ({ page }) => {
    test.setTimeout(240_000);
    await page.setViewportSize({ width, height });
    for (const path of PAGES) {
      await page.goto(`/settings/${path}`);
      await page.locator('[data-settings-content]').waitFor();
      await page.waitForLoadState('networkidle');
      const m = await measure(page);
      expect(m.past, `${path}: wider than its page`).toBeLessThanOrEqual(0);
      expect(m.cut, `${path}: a text cut short`).toEqual([]);
      expect(new Set(m.groups.map((g) => Math.round(g.head.left))).size, path).toBeLessThanOrEqual(1);
    }
  });

test('Général: the sample follows the theme, the size and the spacing', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/settings/general');
  const mail = page.locator('[data-preview] > div').first();
  const look = () =>
    mail.evaluate((el) => {
      const s = getComputedStyle(el);
      return { size: Number.parseFloat(s.fontSize), high: el.clientHeight, ink: s.color };
    });
  const before = await look();
  await page.getByText('Grande', { exact: true }).click();
  await expect.poll(async () => (await look()).size).toBeGreaterThan(before.size);
  await page.getByText('Aéré', { exact: true }).click();
  await expect.poll(async () => (await look()).high).toBeGreaterThan(before.high + 4);
  await page.getByText('Clair', { exact: true }).click();
  await expect.poll(async () => (await look()).ink).not.toBe(before.ink);
});

test('the arrow, Échap and the browser go back to where they opened from', async ({ page }) => {
  await page.goto('/calendar');
  const event = page.getByRole('button', { name: 'Nouvel événement' });
  await expect(event).toBeVisible();
  const open = async () => {
    await page.keyboard.press('Control+,');
    await expect(page).toHaveURL(/\/settings\/general$/);
    await expect(settingsPage(page, 'Général')).toBeVisible();
    await expect(event).toBeHidden();
  };
  await open();
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL(/\/calendar$/);
  await expect(event).toBeVisible();

  await open();
  await settingsPage(page, 'Général').getByRole('button', { name: 'Fermer les réglages' }).click();
  await expect(page).toHaveURL(/\/calendar$/);

  await open();
  await page.goBack();
  await expect(page).toHaveURL(/\/calendar$/);
  await expect(event).toBeVisible();
});

test('typed straight, the address opens; a #part scrolls to its page; Échap goes to the mail', async ({
  page,
}) => {
  await page.goto('/settings/mail#rules');
  await expect(settingsPage(page, 'Courrier')).toBeVisible();
  await expect(page.locator('#settings-rules')).toBeInViewport();
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL(/\/mail$/);
});

test('the keyboard starts at the title and goes back to the profile button', async ({ page }) => {
  await page.goto('/mail');
  const profile = page.getByRole('button', { name: /Profil et réglages/ });
  await profile.click();
  await page.getByRole('menuitem', { name: 'Réglages' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Général' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL(/\/mail$/);
  await expect(profile).toBeFocused();
});

test('Échap closes a dialog of the settings, then the settings', async ({ page }) => {
  await page.goto('/settings/general');
  await page.getByRole('button', { name: 'Personnaliser : Raccourcis clavier' }).click();
  await expect(page.getByRole('dialog', { name: 'Raccourcis clavier' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page).toHaveURL(/\/settings\/general$/);
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL(/\/mail$/);
});

test('the search field filters the left column', async ({ page }) => {
  await page.goto('/settings/general');
  const settings = settingsPage(page, 'Général');
  await settings.getByRole('searchbox', { name: 'Rechercher un réglage' }).fill('inscriptions');
  const links = settings.getByRole('navigation', { name: 'Sections des réglages' }).getByRole('link');
  await expect(links.first()).toHaveText('Inscriptions');
});
