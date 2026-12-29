// A file of the app that does not come because the network goes while it is on its way (app/lazyFile.tsx). It used to
// take the whole app to the error page. The file is held back until the network is gone, so that it is always lost.
import { type BrowserContext, expect, type Page, type Route, test } from '@playwright/test';

/** Holds back the files of that name; `cut` loses those asked for so far, and those asked for until `mend`. */
async function hold(context: BrowserContext, files: RegExp) {
  const held: Route[] = [];
  let state: 'held' | 'cut' | 'mended' = 'held';
  let asked = () => {};
  const first = new Promise<void>((resolve) => {
    asked = resolve;
  });
  await context.route(files, async (route) => {
    asked();
    if (state === 'mended') return route.continue();
    if (state === 'cut') return route.abort('internetdisconnected');
    held.push(route);
  });
  return {
    first,
    cut: async () => {
      state = 'cut';
      for (const route of held.splice(0)) await route.abort('internetdisconnected');
    },
    mend: () => {
      state = 'mended';
    },
  };
}

const errorPage = (page: Page) => page.getByText("Quelque chose s'est mal passé");
const subject = (page: Page) => page.getByRole('textbox', { name: 'Objet' });
const mark = (page: Page) =>
  page.evaluate(() => {
    (window as unknown as { __before: boolean }).__before = true;
  });
const sameDocument = (page: Page) =>
  page.evaluate(() => (window as unknown as { __before?: boolean }).__before === true);

for (const kind of ['css', 'js'] as const) {
  test(`the reading pane's ${kind} is lost with the network: the list stays, the pane comes back`, async ({
    page,
    context,
  }) => {
    const files = await hold(context, new RegExp(`/assets/ReadingPane-[\\w-]+\\.${kind}$`));
    await page.goto('/mail');
    await expect(page.getByRole('main')).toBeVisible();
    await files.first;
    await mark(page);
    await context.setOffline(true);
    await files.cut();
    await expect(page.getByText('Hors ligne')).toBeVisible();
    // Long enough for the file's failure to be drawn.
    await page.waitForTimeout(1_000);
    await expect(errorPage(page)).toHaveCount(0);
    await expect(page.getByRole('main')).toBeVisible();
    await expect(page.getByRole('region', { name: 'Lecture' })).toBeVisible();

    files.mend();
    await context.setOffline(false);
    await expect(page.getByText('Hors ligne')).toBeHidden();
    await page
      .getByRole('region', { name: 'Liste des mails' })
      .getByRole('link', { name: /Mathieu, Re: shadow run G3/ })
      .click();
    const reading = page.getByRole('region', { name: 'Lecture' });
    await expect(reading.getByRole('heading', { name: 'Re: shadow run G3' })).toBeVisible();
    // With its styles: every stylesheet the page names is there.
    await expect
      .poll(() =>
        page.evaluate(() =>
          [...document.querySelectorAll<HTMLLinkElement>('link[rel=stylesheet]')]
            .filter((link) => !link.sheet)
            .map((link) => link.href),
        ),
      )
      .toEqual([]);
    expect(await sameDocument(page)).toBe(true);
  });
}

test('a screen lost with the network says so in its place, and the mail being written stays', async ({
  page,
  context,
}) => {
  const files = await hold(context, /\/assets\/Calendar-[\w-]+\.js$/);
  await page.goto('/mail');
  await page.getByRole('button', { name: 'Écrire', exact: true }).click();
  await subject(page).fill('Devis de la toiture');
  await mark(page);
  await files.first;
  await context.setOffline(true);
  await files.cut();
  await page
    .getByRole('navigation', { name: 'Applications' })
    .getByRole('link', { name: /^Agenda/ })
    .click();
  await expect(page.getByRole('main').getByText('Hors ligne : impossible de charger.')).toBeVisible();
  await expect(page.getByRole('main').getByRole('button', { name: 'Réessayer' })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Applications' })).toBeVisible();
  await expect(subject(page)).toHaveValue('Devis de la toiture');

  files.mend();
  await context.setOffline(false);
  await expect(page.getByText('impossible de charger')).toHaveCount(0);
  await expect(page.getByRole('main').getByRole('button', { name: "Aujourd'hui" }).first()).toBeVisible();
  await expect(subject(page)).toHaveValue('Devis de la toiture');
  expect(await sameDocument(page)).toBe(true);
});
