// "Chercher dans mes mails": the AI button at the right of the search field opens the Assistant column in search
// mode. It names the provider the snippets go to before anything is sent, shows the searches the model runs and
// lists the mail found (MSW fixture mocks/aiChat.ts, no provider is called), each opening in the reading pane.
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';

const require = createRequire(import.meta.url);
const NOW = new Date('2026-11-30T12:00:00+01:00');
const PARCEL = '00000000-0000-4000-8000-000000007102';
const shots = join(import.meta.dirname, '..', 'test-results', 'ai-search');

async function openSearch(page: Page) {
  await page.clock.setFixedTime(NOW);
  await page.goto('/mail');
  await page.evaluate(() => document.fonts.ready);
  const button = page.getByRole('button', { name: "Chercher avec l'IA" });
  await button.click();
  const dock = page.getByRole('region', { name: 'Assistant' });
  await expect(dock).toBeVisible();
  return { button, dock };
}

async function axe(page: Page) {
  await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
  return page.evaluate(async () => {
    const run = (window as unknown as { axe: { run: (ctx: Document) => Promise<{ violations: unknown[] }> } })
      .axe.run;
    return (await run(document)).violations;
  });
}

test('the AI button of the search field finds mail described in words and opens it', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('plimail.mock.chatPaceMs', '30'));
  await page.clock.setFixedTime(NOW);
  await page.goto('/mail');
  const field = page.getByRole('searchbox', { name: /Rechercher/ });
  const button = page.getByRole('button', { name: "Chercher avec l'IA" });
  // At the right of the search field, on its line.
  const f = await field.boundingBox();
  const b = await button.boundingBox();
  if (!f || !b) throw new Error('no box for the search field or its AI button');
  expect(b.x).toBeGreaterThan(f.x + f.width);
  expect(Math.abs(b.y + b.height / 2 - (f.y + f.height / 2))).toBeLessThan(4);

  const { dock } = await openSearch(page);
  await expect(button).toHaveAttribute('aria-expanded', 'true');
  await expect(dock).toContainText('Chercher dans mes mails');
  await expect(dock).toContainText(
    'La recherche IA envoie votre demande, les en-têtes et de courts extraits des mails trouvés à Mistral AI.',
  );
  const ask = dock.getByRole('textbox', { name: 'Votre demande à l’assistant' });
  await expect(ask).toBeFocused();
  await ask.fill('le suivi du colis');
  await page.keyboard.press('Enter');
  await expect(dock.getByText('Recherche : colis')).toBeVisible();
  const found = dock.getByRole('list', { name: '1 mail trouvé' });
  await expect(found).toBeVisible();
  await expect(found).toContainText('La Poste');
  await expect(found).toContainText('Distribution effectuée : colis de Digitec');

  mkdirSync(shots, { recursive: true });
  await page.mouse.move(0, 899);
  await page.screenshot({ path: join(shots, 'search-found.png') });

  await found.getByRole('link').click();
  await expect(page).toHaveURL(new RegExp(`m=${PARCEL}`));
  const reading = page.getByRole('region', { name: 'Lecture' });
  await expect(
    reading.getByRole('heading', { name: 'Distribution effectuée : colis de Digitec' }),
  ).toBeVisible();
  // The column stays on the search while the message is read.
  await expect(found).toBeVisible();
  await page.screenshot({ path: join(shots, 'search-opened.png') });
});

for (const theme of ['dark', 'light'] as const) {
  test(`axe finds no violation with the AI search open and its list shown (${theme})`, async ({ page }) => {
    await page.addInitScript((t) => localStorage.setItem('plimail.theme', t), theme);
    const { dock } = await openSearch(page);
    await dock.getByRole('button', { name: 'La facture Swisscom de novembre' }).click();
    await expect(dock.getByText('Aucun mail trouvé.')).toBeVisible();
    await dock.getByRole('textbox', { name: 'Votre demande à l’assistant' }).fill('colis');
    await page.keyboard.press('Enter');
    await expect(dock.getByRole('list', { name: '1 mail trouvé' })).toBeVisible();
    await expect(dock).toHaveAttribute('aria-busy', 'false');
    expect(await axe(page)).toEqual([]);
    mkdirSync(shots, { recursive: true });
    await page.mouse.move(0, 899);
    await page.screenshot({ path: join(shots, `search-${theme}.png`) });
  });
}
