// The bots of the team chat (specs/api/chat-bots.md) in a real Chromium against the mock server
// (src/mocks/chatBots.ts): the bot channel, the completion of a command, the notice of a command typed elsewhere,
// the administration with its token shown once, and a bot's tile in a voice room; at desktop and phone width, in
// both themes. `BOTS_SHOTS` (a folder) is where the screenshots go.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import { settingsPage } from './settingsPage.ts';

const NOW = new Date('2026-12-17T10:00:00+01:00');
const BOTS = '00000000-0000-4000-8000-000000007110';
const SUPPORT = '00000000-0000-4000-8000-000000007101';
const ATELIER = '00000000-0000-4000-8000-000000007101';
const shots = process.env.BOTS_SHOTS ?? join(import.meta.dirname, '..', 'test-results', 'bots');

type MockBots = {
  say(text: string, card?: unknown): string;
  edit(text: string, card?: unknown, id?: string): void;
  join(room: string, status?: { text: string; url: string | null } | null): void;
};
const mock = <T>(page: Page, fn: (m: MockBots) => T) =>
  page.evaluate(`(${fn.toString()})(window.__mockBots)`) as Promise<T>;

async function start(page: Page, light: boolean) {
  await page.clock.setFixedTime(NOW);
  await page.addInitScript((light) => {
    localStorage.setItem('plimail.mock.bots', '1');
    if (light) {
      localStorage.setItem('plimail.mock.theme', 'light');
      localStorage.setItem('plimail.theme', 'light');
    }
  }, light);
}

async function shot(page: Page, name: string) {
  mkdirSync(shots, { recursive: true });
  await page.mouse.move(0, 0);
  await page.screenshot({ path: join(shots, `${name}.png`) });
}

for (const light of [false, true]) {
  const theme = light ? 'light' : 'dark';

  test(`the bot channel: messages, edit in place, completion, help (${theme})`, async ({ page }) => {
    await start(page, light);
    await page.goto('/chat');
    const nav = page.getByRole('navigation', { name: /Messagerie/ });
    const link = nav.getByRole('link', { name: /djsnake/ });
    await expect(link).toBeVisible();
    await shot(page, `nav-${theme}`);
    await link.click();
    await expect(page.getByRole('heading', { level: 1, name: 'bots' })).toBeVisible();
    const list = page.getByRole('list', { name: '#bots' });
    await expect(list.getByText('Bot', { exact: true }).first()).toBeVisible();
    await expect(list.getByText('Around the World', { exact: true })).toBeVisible();

    // A "now playing" message edited in place: no flicker (the node stays), no "(modifié)".
    const id = await mock(page, (m) => m.say('Titre : Veridis Quo'));
    const row = list.getByText('Titre : Veridis Quo');
    await expect(row).toBeVisible();
    const handle = await row.elementHandle();
    await page.evaluate(
      (id) =>
        (window as unknown as { __mockBots: MockBots }).__mockBots.edit('Titre : One More Time', null, id),
      id,
    );
    await expect(list.getByText('Titre : One More Time')).toBeVisible();
    expect(await handle?.evaluate((el) => el.isConnected)).toBe(true);
    await expect(page.getByText('(modifié)')).toHaveCount(0);

    const box = page.getByRole('textbox', { name: /Écrire/ });
    await box.fill('');
    await box.press('!');
    await expect(page.getByRole('listbox', { name: 'Commandes des bots' })).toBeVisible();
    await shot(page, `completion-${theme}`);
    await box.press('ArrowDown');
    await box.press('Enter');
    await expect(box).toHaveValue('!pause ');
    await box.fill('');

    await page.getByRole('button', { name: 'Aide des commandes' }).click();
    await expect(page.getByRole('dialog').getByRole('heading', { name: 'djsnake' })).toBeVisible();
    await shot(page, `help-${theme}`);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });

  test(`a command typed elsewhere, the administration, a bot in a room (${theme})`, async ({ page }) => {
    await start(page, light);
    await page.goto(`/chat?c=${SUPPORT}`);
    const box = page.getByRole('textbox', { name: /Écrire/ });
    await expect(page.getByRole('link', { name: /djsnake/ })).toBeVisible();
    await box.fill('!skip');
    await box.press('Enter');
    const notice = page.getByRole('group', { name: 'Les commandes se tapent dans #bots' });
    await expect(notice).toBeVisible();
    await expect(notice.getByRole('button', { name: 'Aller dans #bots' })).toBeFocused();
    await shot(page, `notice-${theme}`);
    await notice.getByRole('button', { name: 'Aller dans #bots' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'bots' })).toBeVisible();
    await expect(page.getByRole('textbox', { name: /Écrire/ })).toHaveValue('!skip');

    await page.getByRole('button', { name: 'Aide des commandes' }).click();
    await page.getByRole('button', { name: 'Gérer les bots' }).click();
    const dialog = settingsPage(page, 'Bots');
    await dialog.getByRole('button', { name: 'Nouveau bot' }).click();
    const form = page.getByRole('dialog', { name: 'Nouveau bot' });
    await form.getByLabel('Nom').fill('metro');
    await form.getByLabel('Préfixe des commandes').fill('%');
    await form.getByRole('button', { name: 'Créer le bot' }).click();
    await expect(dialog.getByLabel('Jeton du bot')).toHaveValue(/^plb_/);
    await shot(page, `token-${theme}`);
    await dialog.getByRole('button', { name: 'J’ai copié le jeton' }).click();
    await shot(page, `admin-${theme}`);
    await dialog.getByRole('button', { name: 'Fermer' }).click();

    await page.goto(`/chat?room=${ATELIER}`);
    await page.getByRole('button', { name: 'Rejoindre' }).click();
    await expect(page.getByRole('list', { name: 'Participants' })).toBeVisible();
    await mock(page, (m) =>
      m.join('Atelier', { text: 'Daft Punk - Around the World', url: 'https://example.org/track' }),
    );
    const tile = page
      .getByRole('list', { name: 'Participants' })
      .getByRole('listitem')
      .filter({ hasText: 'djsnake' });
    await expect(tile.getByRole('link', { name: 'Daft Punk - Around the World' })).toHaveAttribute(
      'rel',
      /noopener/,
    );
    await expect(tile.getByText('Bot', { exact: true })).toBeVisible();
    await shot(page, `room-${theme}`);
  });
}

test.describe('at phone width', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  for (const light of [false, true]) {
    const theme = light ? 'light' : 'dark';
    test(`at phone width (${theme})`, async ({ page }) => {
      await start(page, light);
      await page.goto(`/chat?c=${BOTS}`);
      const box = page.getByRole('textbox', { name: /Écrire/ });
      await expect(box).toBeVisible();
      await box.fill('');
      await shot(page, `phone-channel-${theme}`);
      await box.press('?');
      await expect(page.getByRole('listbox', { name: 'Commandes des bots' })).toBeVisible();
      await shot(page, `phone-completion-${theme}`);
      await box.fill('');
      await page.goto(`/chat?c=${SUPPORT}`);
      const other = page.getByRole('textbox', { name: /Écrire/ });
      await other.fill('!queue');
      await other.press('Enter');
      await expect(page.getByRole('group', { name: /Les commandes se tapent/ })).toBeVisible();
      await shot(page, `phone-notice-${theme}`);

      await page.goto(`/chat?room=${ATELIER}`);
      await page.getByRole('button', { name: 'Rejoindre' }).click();
      await expect(page.getByRole('list', { name: 'Participants' })).toBeVisible();
      await mock(page, (m) =>
        m.join('Atelier', { text: 'Daft Punk - Around the World', url: 'https://example.org/track' }),
      );
      await expect(page.getByRole('link', { name: 'Daft Punk - Around the World' })).toBeVisible();
      await shot(page, `phone-room-${theme}`);
      const wide = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
      expect(wide).toBe(false);
    });
  }
});
