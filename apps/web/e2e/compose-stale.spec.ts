// Écrire in a tab opened before a deploy: the server no longer has the compose chunk that tab's build names.
// It used to take the whole app to the error page (a bare TypeError, "Failed to fetch dynamically imported
// module"). The deploy is played by answering the chunk with the page, as the server did for a missing file.
import { type BrowserContext, expect, type Page, test } from '@playwright/test';
import { fromPicker } from './fromPicker.ts';

const CHUNK = /\/assets\/ComposeWindow-[\w-]+\.js$/;

/** From now on the compose chunk is gone from the server. Returns how to bring it back. */
async function deploy(context: BrowserContext): Promise<() => Promise<void>> {
  const gone = (route: Parameters<Parameters<BrowserContext['route']>[1]>[0]) =>
    route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>Plimail</title>' });
  await context.route(CHUNK, gone);
  return () => context.unroute(CHUNK, gone);
}

async function expectComposeOpen(page: Page) {
  await expect(
    fromPicker(page.getByRole('region', { name: 'Nouveau message' })),
  ).toBeVisible();
  await expect(page.getByText("Quelque chose s'est mal passé")).toHaveCount(0);
}

test('Écrire opens though a deploy then removed its chunk', async ({ page, context }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`${e.name}: ${e.message}`));
  const loaded = page.waitForResponse((r) => CHUNK.test(r.url()));
  await page.goto('/mail');
  await expect(page.getByRole('button', { name: 'Écrire' })).toBeVisible();
  await loaded;
  await deploy(context);
  await page.getByRole('button', { name: 'Écrire' }).click();
  await expectComposeOpen(page);
  expect(errors).toEqual([]);
});

test('Écrire reloads once, not the error page, when its chunk is gone', async ({ page, context }) => {
  const undeploy = await deploy(context);
  await page.goto('/mail');
  await expect(page.getByRole('button', { name: 'Écrire' })).toBeVisible();
  // The reloaded page is the new build, whose chunk is there.
  const reloaded = page.waitForRequest((r) => r.isNavigationRequest()).then(undeploy);
  await page.getByRole('button', { name: 'Écrire' }).click();
  await reloaded;
  await expect(page.getByRole('button', { name: 'Écrire' })).toBeVisible();
  await page.getByRole('button', { name: 'Écrire' }).click();
  await expectComposeOpen(page);
});
