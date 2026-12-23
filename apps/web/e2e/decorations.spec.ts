// The decorations of the Messagerie in a real Chromium against the mock server (src/mocks/chatDecorations.ts): around
// the photos in the conversation, the list and the call tiles, the card of an author and its large photo, the picker of
// the profile menu, the lists and the reading of mails, in both themes. `DECO_SHOTS` (a folder) is where the screenshots go.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';

const NOW = new Date('2026-12-23T10:00:00+01:00');
const ATELIER = '00000000-0000-4000-8000-000000007101';
const shots = process.env.DECO_SHOTS ?? join(import.meta.dirname, '..', 'test-results', 'decorations');

async function start(page: Page, light: boolean, mine?: string) {
  await page.clock.setFixedTime(NOW);
  await page.addInitScript(
    ({ light, mine }) => {
      if (light) {
        localStorage.setItem('plimail.mock.theme', 'light');
        localStorage.setItem('plimail.theme', 'light');
      }
      if (mine) localStorage.setItem('plimail.mock.deco', mine);
      // The real images, put next to the build for the screenshots (`public/deco-real`, never in git).
      localStorage.setItem('plimail.mock.decoReal', '1');
    },
    { light, mine },
  );
}

/**
 * Measured in the browser: no decoration is cut by the window or by a box that clips, none crosses a text, an icon, a
 * picture of its neighbours or another decoration. The text and the icons inside its own avatar do not count (the photo
 * is inside the frame).
 */
async function expectDecorationsClear(page: Page, min = 1) {
  await page.waitForLoadState('networkidle');
  const report = await page.evaluate(() => {
    type R = { l: number; t: number; r: number; b: number };
    const rect = (r: DOMRect): R => ({ l: r.left, t: r.top, r: r.right, b: r.bottom });
    const hit = (a: R, b: R) => a.l < b.r - 0.5 && b.l < a.r - 0.5 && a.t < b.b - 0.5 && b.t < a.b - 0.5;
    const imgs = [...document.querySelectorAll<HTMLImageElement>('img[data-decoration]')].filter((i) => {
      const r = i.getBoundingClientRect();
      return r.width > 0 && getComputedStyle(i).visibility !== 'hidden';
    });
    const problems: string[] = [];
    const boxes = imgs.map((i) => rect(i.getBoundingClientRect()));
    const own = (img: Element) => img.parentElement as HTMLElement;
    // Only the avatars that are in view: one scrolled half out of its list is the list's business.
    const inView = (img: Element) => {
      const a = rect(own(img).getBoundingClientRect());
      if (a.l < 0 || a.t < 0 || a.r > innerWidth || a.b > innerHeight) return false;
      for (let el = own(img).parentElement; el && el !== document.body; el = el.parentElement) {
        const cs = getComputedStyle(el);
        if (cs.overflowY === 'auto' || cs.overflowY === 'scroll') {
          const c = rect(el.getBoundingClientRect());
          if (a.t < c.t || a.b > c.b) return false;
        }
      }
      return true;
    };
    imgs.forEach((img, n) => {
      if (!inView(img)) return;
      const box = boxes[n] as R;
      const label = `${img.dataset.decoration}@${Math.round(box.l)},${Math.round(box.t)}`;
      if (box.l < -0.5 || box.t < -0.5 || box.r > innerWidth + 0.5 || box.b > innerHeight + 0.5)
        problems.push(`${label} leaves the window`);
      for (let el = own(img).parentElement; el && el !== document.body; el = el.parentElement) {
        const cs = getComputedStyle(el);
        if (cs.overflowX !== 'visible' || cs.overflowY !== 'visible') {
          const c = el.getBoundingClientRect();
          // Scrollers and clipping boxes that hold it: it must be whole inside.
          if (box.l < c.left - 0.5 || box.r > c.right + 0.5 || box.t < c.top - 0.5 || box.b > c.bottom + 0.5)
            problems.push(
              `${label} is cut by <${el.tagName.toLowerCase()} class="${String(el.className).slice(0, 40)}">`,
            );
        }
      }
      // Two decorations meet when their rings do: the corners of an image are empty, so each is taken at 84 % (the
      // ornaments reach the edge of the image only at a few points).
      const core = (b: R): R => {
        const gx = ((b.r - b.l) * 0.16) / 2;
        const gy = ((b.b - b.t) * 0.16) / 2;
        return { l: b.l + gx, r: b.r - gx, t: b.t + gy, b: b.b - gy };
      };
      boxes.forEach((other, m) => {
        if (m > n && hit(core(box), core(other)))
          problems.push(`${label} meets ${(imgs[m] as HTMLElement).dataset.decoration}`);
      });
      const mine = own(img);
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const text = node.textContent?.trim();
        const parent = node.parentElement;
        if (!text || !parent || mine.contains(parent) || getComputedStyle(parent).visibility === 'hidden')
          continue;
        if (parent.closest('[aria-hidden="true"], .sr-only, script, style')) continue;
        // Text hidden for the eye (clipped to a pixel): not a text to cover.
        let hiddenText = false;
        for (let el: HTMLElement | null = parent; el && el !== document.body; el = el.parentElement)
          if (el.offsetWidth <= 2 || el.offsetHeight <= 2) hiddenText = true;
        if (hiddenText) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        for (const r of range.getClientRects())
          if (r.width > 2 && r.height > 2 && hit(box, rect(r)))
            problems.push(`${label} covers the text "${text.slice(0, 30)}"`);
      }
      for (const other of document.querySelectorAll('svg, img:not([data-decoration])')) {
        if (mine.contains(other) || other.closest('[aria-hidden="true"]') !== null) continue;
        const r = other.getBoundingClientRect();
        if (r.width > 0 && hit(box, rect(r)))
          problems.push(`${label} covers <${other.tagName.toLowerCase()}>`);
      }
    });
    return { count: imgs.length, problems };
  });
  expect(report.count).toBeGreaterThanOrEqual(min);
  expect(report.problems).toEqual([]);
}

/** The conversation opens scrolled to its last message: show its beginning, where the first photo is whole. */
async function toTop(page: Page) {
  await page.locator('img[data-decoration]').first().waitFor();
  await page.locator('[class*="_scroller_"]').first().evaluate((e) => {
    e.scrollTop = 0;
  });
}

async function shot(page: Page, name: string) {
  mkdirSync(shots, { recursive: true });
  await page.mouse.move(0, 0);
  await page.screenshot({ path: join(shots, `${name}.png`) });
}

for (const light of [false, true]) {
  const theme = light ? 'light' : 'dark';

  test(`in the conversation, the list, the card and the large photo (${theme})`, async ({ page }) => {
    await start(page, light, 'mythique');
    await page.goto('/chat');
    await toTop(page);
    const people = page.getByRole('list', { name: 'Personnes' });
    await expect(people.getByText(/Claire/).first()).toBeVisible();
    await expect(page.locator('img[data-decoration]').first()).toBeVisible();
    // The frame is in the first 128 px file in the lists; no photo is ever blocked by it.
    const img = page.locator('[data-decoration="inferno"]').first();
    await expect(img).toBeVisible();
    expect(await img.evaluate((e) => getComputedStyle(e).pointerEvents)).toBe('none');
    await shot(page, `discussion-${theme}`);
    await expectDecorationsClear(page, 2);

    await page.getByRole('button', { name: 'Profil de Théo Rossier' }).first().click();
    const card = page.getByRole('dialog', { name: 'Théo Rossier' });
    await expect(card).toBeVisible();
    await expect(card.locator('[data-decoration="inferno"]')).toBeVisible();
    await shot(page, `card-${theme}`);
    await card.getByRole('button', { name: 'Photo de Théo Rossier' }).click();
    const large = page.getByRole('dialog', { name: 'Photo de Théo Rossier' });
    await expect(large).toBeVisible();
    await shot(page, `large-${theme}`);
    await page.keyboard.press('Escape');
    await expect(large).toBeHidden();
  });

  test(`the picker of the profile menu (${theme})`, async ({ page }) => {
    await start(page, light);
    await page.goto('/chat');
    await toTop(page);
    await page.getByRole('button', { name: /^Noé ?Profil et réglages$/ }).click();
    await page.getByRole('menuitem', { name: /Décoration/ }).click();
    const grid = page.getByRole('radiogroup', { name: 'Décoration' });
    await expect(grid).toBeVisible();
    await expect(grid.getByRole('radio')).toHaveCount(15);
    // A decoration is unique in an organisation: three are worn by others (greyed, with who wears them), none by me.
    for (const taken of [/^Mythique/, /^Diamant/, /^Inferno/]) {
      await expect(page.getByRole('radio', { name: taken })).toHaveAttribute('aria-disabled', 'true');
      await page.getByRole('radio', { name: taken }).click({ force: true });
      await expect(page.getByRole('radio', { name: taken })).toHaveAttribute('aria-checked', 'false');
    }
    await page.getByRole('radio', { name: /^Cosmos/ }).click();
    await expect(page.getByRole('radio', { name: /^Cosmos/ })).toHaveAttribute('aria-checked', 'true');
    await page.getByRole('radio', { name: /^Phénix/ }).click();
    await expect(page.getByRole('radio', { name: /^Phénix/ })).toHaveAttribute('aria-checked', 'true');
    await page.waitForLoadState('networkidle');
    await shot(page, `choice-${theme}`);
    for (const cell of await grid.getByRole('radio').all())
      await expect(cell.locator('img[data-decoration], img[src*=decorations]')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(grid).toBeHidden();
    // Worn at once: the rail and the conversation carry it.
    await expect(page.locator('[data-decoration="phenix"]').first()).toBeVisible();
    await shot(page, `rail-${theme}`);
    await expectDecorationsClear(page, 2);
  });

  test(`the mails: the list and the reading wear the frame of a sender with an address (${theme})`, async ({
    page,
  }) => {
    await start(page, light, 'phenix');
    await page.goto('/mail');
    const row = page.locator('[data-row] [data-decoration]').first();
    await expect(row).toBeVisible({ timeout: 15_000 });
    await shot(page, `mails-${theme}`);
    await expectDecorationsClear(page, 2);
    await page
      .locator('[data-row]')
      .filter({ has: page.locator('[data-decoration]') })
      .first()
      .click();
    await page.waitForLoadState('networkidle');
    await shot(page, `reading-${theme}`);
    await expectDecorationsClear(page, 2);
  });

  test(`the call tiles keep the speaking ring above the frame (${theme})`, async ({ page }) => {
    await start(page, light, 'cosmos');
    await page.goto(`/chat?room=${ATELIER}`);
    await page.getByRole('button', { name: 'Rejoindre' }).click();
    const tiles = page.getByRole('list', { name: 'Participants' });
    await expect(tiles.getByText('Théo Rossier')).toBeVisible();
    await page.evaluate(
      `window.__mockRooms.patch('00000000-0000-4000-8000-000000000901', { speaking: true })`,
    );
    await expect(tiles.locator('[data-decoration="inferno"]')).toBeVisible();
    await shot(page, `call-${theme}`);
    await expectDecorationsClear(page, 2);
  });

  test(`the voice room in the list keeps its people apart (${theme})`, async ({ page }) => {
    await start(page, light, 'mythique');
    await page.goto(`/chat?room=${ATELIER}`);
    await page.getByRole('button', { name: 'Rejoindre' }).click();
    await expect(page.getByRole('navigation').getByText('Théo Rossier').first()).toBeVisible();
    await shot(page, `room-${theme}`);
    await expectDecorationsClear(page, 1);
  });
}
