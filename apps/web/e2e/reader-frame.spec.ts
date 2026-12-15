// The mail's frame (the big card) is the only rectangle: its background follows the mail's light or dark theme and
// the body sits straight on it, with no second box nested inside.
import { expect, type Page, test } from '@playwright/test';

const THREAD = '00000000-0000-4000-8000-000000007001';

async function open(page: Page) {
  await page.goto(`/mail?m=${THREAD}`);
  await expect(
    page.frameLocator('iframe[title="Contenu du mail"]').getByText('On peut le lancer ce soir si tu valides de ton côté.'),
  ).toBeVisible({ timeout: 20_000 });
}

/** Between the body's frame and the card around it: every ancestor, with what could draw a rectangle. */
function chain(page: Page) {
  return page.locator('iframe[title="Contenu du mail"]').evaluate((el) => {
    const out: { border: string; bg: string; radius: string; scheme: string | null }[] = [];
    for (let n = el.parentElement; n; n = n.parentElement) {
      const c = getComputedStyle(n);
      out.push({
        border: c.borderTopWidth,
        bg: c.backgroundColor,
        radius: c.borderTopLeftRadius,
        scheme: n.getAttribute('data-scheme'),
      });
      if (n.hasAttribute('data-scheme') || n.tagName === 'SECTION') break;
    }
    return out;
  });
}

for (const app of ['dark', 'light'] as const) {
  test(`no rectangle inside the mail's frame, frame background per theme (app ${app})`, async ({ page }) => {
    await page.addInitScript((t) => localStorage.setItem('plimail.theme', t), app);
    await open(page);
    const card = await chain(page);
    const frame = card.at(-1);
    expect(frame?.scheme).not.toBeNull();
    // Only the frame (the last) has a border; nothing between it and the body draws a box.
    for (const inner of card.slice(0, -1)) {
      expect(inner.border).toBe('0px');
      expect(inner.bg).toBe('rgba(0, 0, 0, 0)');
    }
    expect(await page.locator('[data-body-box]').count()).toBe(0);
    const toggle = page.getByRole('button', { name: 'Afficher ce mail en clair ou en sombre' });
    const bgOf = () =>
      page
        .locator('iframe[title="Contenu du mail"]')
        .evaluate((el) => {
          for (let n = el.parentElement; n; n = n.parentElement)
            if (n.hasAttribute('data-scheme')) return getComputedStyle(n).backgroundColor;
          return '';
        });
    const before = await bgOf();
    await toggle.click();
    await expect.poll(bgOf).not.toBe(before);
  });
}
