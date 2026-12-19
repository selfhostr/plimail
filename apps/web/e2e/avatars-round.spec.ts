// Avatars are circles everywhere, as on mobile: the favicon fills the circle (cover) and the circle clips it,
// with no padded square inside it, in both themes.
import { expect, type Page, test } from '@playwright/test';

async function geometry(page: Page) {
  return page
    .locator('[data-row] button img')
    .first()
    .evaluate((img) => {
      const fav = img.parentElement as HTMLElement;
      const a = fav.getBoundingClientRect();
      const b = img.getBoundingClientRect();
      const f = getComputedStyle(fav);
      const i = getComputedStyle(img);
      return {
        w: a.width,
        h: a.height,
        iw: b.width,
        ih: b.height,
        radius: f.borderTopLeftRadius,
        imgRadius: i.borderTopLeftRadius,
        overflow: f.overflow,
        fit: i.objectFit,
        bg: f.backgroundColor,
        loaded: (img as HTMLImageElement).complete,
      };
    });
}

for (const theme of ['dark', 'light'] as const) {
  test(`list favicons are filled circles (${theme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme });
    await page.goto('/mail');
    await expect(page.locator('[data-row] button img').first()).toBeVisible();
    const g = await geometry(page);
    expect(g.w).toBe(g.h);
    // fills the circle, no padding
    expect(g.iw).toBe(g.w);
    expect(g.ih).toBe(g.h);
    // 50% of the box
    expect(g.radius).toBe('50%');
    expect(g.imgRadius).toBe('50%');
    expect(g.overflow).toBe('hidden');
    expect(g.fit).toBe('cover');
    // no grey disc behind the image: no rim around its anti-aliased edge
    expect(g.bg).toBe('rgba(0, 0, 0, 0)');
  });
}

test('the reader, contacts and recipient chips draw round initials', async ({ page }) => {
  await page.goto('/mail');
  await page.getByRole('link', { name: /^Banque Raiffeisen, Calendrier de l'Avent/ }).click();
  const reading = page.getByRole('region', { name: 'Lecture' });
  await expect(reading.getByRole('heading', { name: "Calendrier de l'Avent", level: 2 })).toBeVisible();
  // 4078ff08c: the open message draws no initial before the sender's name.
  await expect(reading.locator('[class*="avatar"]')).toHaveCount(0);
  // The mails of a conversation folded under it keep their round initial.
  await page.getByRole('link', { name: /^Mathieu, Re: shadow run G3/ }).click();
  const folded = reading.getByRole('region', { name: 'Autres mails de cette conversation' });
  const avatar = folded.locator('[class*="foldedAvatar"]').first();
  await expect(avatar).toBeVisible();
  const r = await avatar.evaluate((el) => ({
    radius: getComputedStyle(el).borderTopLeftRadius,
    w: el.getBoundingClientRect().width,
    h: el.getBoundingClientRect().height,
  }));
  expect(r.w).toBe(r.h);
  expect(r.radius).toBe('50%');

  await page.goto('/contacts');
  const av = page.locator('[class*="_av_"]').first();
  await expect(av).toBeVisible();
  const c = await av.evaluate((el) => ({
    radius: getComputedStyle(el).borderTopLeftRadius,
    w: el.getBoundingClientRect().width,
  }));
  expect(c.radius).toBe('50%');
});
