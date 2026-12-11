// A conversation of four mails (canvas « Fils de discussion », A for the list, C for the reader), on the MSW
// "Exemples" folder (mocks/conversationFixtures.ts): one row with its badge, the timeline newest first, the newest
// mail in a card, the unread one open, the separator, and an older one opened from the timeline. Axe and a capture
// in both themes.
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';

const require = createRequire(import.meta.url);
const outDir = join(import.meta.dirname, '..', 'test-results', 'conversation');
const NOW = new Date('2026-11-30T12:00:00+01:00');
const SELFHOSTR = '00000000-0000-4000-8000-000000000102';
const NEWEST = '00000000-0000-4000-8000-000000007974';
const MARC = '00000000-0000-4000-8000-000000007973';
const OLDEST = '00000000-0000-4000-8000-000000007971';
const PATH = `/mail/${SELFHOSTR}/Exemples?m=${NEWEST}`;

test.beforeAll(() => mkdirSync(outDir, { recursive: true }));

async function axe(page: Page) {
  await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
  const violations = await page.evaluate(async () => {
    const run = (
      window as unknown as {
        axe: {
          run: (ctx: Document, opts: object) => Promise<{ violations: { id: string; nodes: unknown[] }[] }>;
        };
      }
    ).axe;
    return (await run.run(document, { iframes: false })).violations;
  });
  expect(violations, JSON.stringify(violations, null, 2)).toEqual([]);
}

/** Light is picked in Réglages as a user does; the router then moves to `path` without a reload (the mock lives with the page). */
async function openIn(page: Page, theme: 'dark' | 'light') {
  await page.clock.setFixedTime(NOW);
  if (theme === 'dark') {
    await page.goto(PATH);
    return;
  }
  await page.goto('/settings/general');
  await page.getByText('Clair', { exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await page.waitForLoadState('networkidle');
  await page.evaluate((to) => {
    history.pushState({}, '', to);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }, PATH);
}

for (const theme of ['dark', 'light'] as const) {
  test(`a conversation of four mails: one row, its timeline, the newest open, the older folded (${theme})`, async ({
    page,
  }) => {
    await openIn(page, theme);
    const list = page.getByRole('region', { name: 'Liste des mails' });
    const reading = page.getByRole('region', { name: 'Lecture' });

    // The list: one row, the people, the badge under the subject; nothing to unfold.
    const row = list.locator('[data-row]').filter({
      has: page.getByRole('link', { name: /^Claire, moi, Marc, Re: Réservation de la salle polyvalente/ }),
    });
    await expect(row).toHaveCount(1);
    await expect(row.getByText('Conversation de 4 mails')).toBeVisible();
    await expect(row.getByRole('button', { name: /fil/ })).toHaveCount(0);
    await expect(list.locator(`[data-row="${MARC}"]`)).toHaveCount(0);

    // The timeline: four chips, newest first, the open mail current.
    const timeline = reading.getByRole('navigation', { name: 'Mails de cette conversation' });
    await expect(timeline.getByText('Cette conversation contient 4 mails')).toBeVisible();
    const chips = timeline.getByRole('button');
    await expect(chips).toHaveText(['CClaire10:24', 'MMarcHier', 'MMoi26 nov.', 'CClaire26 nov.']);
    await expect(chips.nth(0)).toHaveAttribute('aria-current', 'true');

    // The newest in a card with its file under its body; then the separator and the older mails.
    const files = reading.getByRole('region', { name: '1 pièce jointe' }).first();
    await expect(files.getByText('contrat-location-signe.pdf').first()).toBeVisible();
    const older = reading.getByRole('region', { name: '3 mails plus anciens de la conversation' });
    await expect(older).toBeVisible();
    // Marc's mail was unread: open from the start.
    await expect(older.locator('iframe[title="Contenu du mail"]')).toHaveCount(1);
    await expect(
      page
        .frameLocator(`#mail-${MARC} iframe[title="Contenu du mail"]`)
        .getByText('Je peux passer jeudi à 17 h.'),
    ).toBeVisible();
    for (const folded of [/Oui, elle est libre/, /La salle polyvalente est-elle/])
      await expect(older.getByRole('button', { name: folded })).toHaveAttribute('aria-expanded', 'false');
    await page.evaluate(() => document.fonts.ready);
    await page.mouse.move(1430, 890);
    await axe(page);
    await page.screenshot({ path: join(outDir, `conversation-${theme}.png`) });

    // The oldest from the timeline: scrolled to, opened in place with its own file, marked in the timeline.
    await chips.nth(3).click();
    const oldest = page.locator(`#mail-${OLDEST}`);
    await expect(oldest.locator('iframe[title="Contenu du mail"]')).toHaveCount(1);
    await expect(oldest.getByText('plan-de-salle.pdf').first()).toBeVisible();
    await expect(oldest).toBeInViewport();
    await expect(chips.nth(3)).toHaveAttribute('aria-current', 'true');
    await expect(chips.nth(0)).not.toHaveAttribute('aria-current', 'true');
    const body = await oldest.locator('iframe').first().boundingBox();
    const file = await oldest.getByText('plan-de-salle.pdf').first().boundingBox();
    expect(file?.y ?? 0).toBeGreaterThan((body?.y ?? 0) + (body?.height ?? 0) - 1);
    await axe(page);
    await page.mouse.move(1430, 890);
    await page.screenshot({ path: join(outDir, `conversation-oldest-${theme}.png`) });
  });
}

test('j and k step over a conversation as one row', async ({ page }) => {
  await openIn(page, 'dark');
  const list = page.getByRole('region', { name: 'Liste des mails' });
  const row = list.getByRole('link', { name: /^Claire, moi, Marc, Re: Réservation/ });
  await row.focus();
  await page.keyboard.press('j');
  await expect(row).not.toBeFocused();
  await page.keyboard.press('k');
  await expect(row).toBeFocused();
});
