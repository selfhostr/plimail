// A long folder list (retour de Noé, 15 décembre: the list got stuck after scrolling down). The visually hidden
// status lines inside the scrolling column were positioned against the aside, outside its clip, so the aside and
// the page behind (overflow: hidden, no scrollbar) had hidden overflow that any scrollIntoView could scroll to.
import { expect, test } from '@playwright/test';

const ASSO = '00000000-0000-4000-8000-000000000105';

test('a long folder list adds no hidden overflow to the column or the page', async ({ page }) => {
  await page.goto(`/mail/${ASSO}/INBOX`);
  const nav = page.getByRole('navigation', { name: 'Boîtes aux lettres' });
  await expect(nav.getByRole('link', { name: /^Banque/ })).toBeVisible();
  await page.evaluate(() => {
    const rows = document.querySelector(
      'nav[aria-label="Boîtes aux lettres"] [data-folder-drop]',
    )?.parentElement;
    if (!rows?.firstElementChild) throw new Error('no folder rows');
    for (let i = 0; i < 100; i++) rows.appendChild(rows.firstElementChild.cloneNode(true));
  });
  const m = await page.evaluate(() => {
    const aside = document.getElementById('app-nav') as HTMLElement;
    const app = aside.parentElement as HTMLElement;
    const links = aside.querySelectorAll('nav a');
    links[links.length - 1]?.scrollIntoView({ block: 'center' });
    return {
      asideScroll: aside.scrollHeight - aside.clientHeight,
      appScroll: app.scrollHeight - app.clientHeight,
      appTop: app.scrollTop,
    };
  });
  expect(m).toEqual({ asideScroll: 0, appScroll: 0, appTop: 0 });
});
