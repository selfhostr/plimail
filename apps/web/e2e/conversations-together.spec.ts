// Conversations kept together (« Regrouper les mails par conversation »), in a real browser on the MSW mailbox: a frame per
// conversation, a row per mail, the open mail expanded in place in the pane, one mail archived alone, the setting off,
// a long conversation. Captures in both themes go to test-results/conversations-together.
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';

const require = createRequire(import.meta.url);
const outDir = join(import.meta.dirname, '..', 'test-results', 'conversations-together');
const NOW = new Date('2026-11-30T12:00:00+01:00');
const SELFHOSTR = '00000000-0000-4000-8000-000000000102';
const NEWEST = '00000000-0000-4000-8000-000000007974';
const OLDEST = '00000000-0000-4000-8000-000000007971';
const MARC = '00000000-0000-4000-8000-000000007973';
const EXEMPLES = `/mail/${SELFHOSTR}/Exemples`;

test.beforeAll(() => mkdirSync(outDir, { recursive: true }));

const list = (page: Page) => page.getByRole('region', { name: 'Liste des mails' });
const reading = (page: Page) => page.getByRole('region', { name: 'Lecture' });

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

/** The router moves to `path` without a reload (the mock mailbox lives with the page). */
async function go(page: Page, path: string) {
  await page.evaluate((to) => {
    history.pushState({}, '', to);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }, path);
}

/** The setting is on and the theme as asked, picked in Réglages as a user does. */
async function prepare(page: Page, theme: 'dark' | 'light', together = true) {
  await page.clock.setFixedTime(NOW);
  await page.goto('/settings/general');
  if (theme === 'light') {
    await page.getByText('Clair', { exact: true }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  }
  await page
    .getByRole('navigation', { name: 'Sections des réglages' })
    .getByRole('link', { name: 'Courrier' })
    .click();
  // The mockup's preferences keep the conversations apart: switching it on is what a user does.
  const keep = page.getByRole('switch', { name: 'Regrouper les mails par conversation' });
  await page.waitForLoadState('networkidle');
  // The switch shows « on » until the preferences have arrived: clicking before would switch it off.
  await expect(keep).not.toBeChecked();
  if (together) {
    await keep.click();
    await expect(keep).toBeChecked();
  }
  await page.waitForLoadState('networkidle');
}

for (const theme of ['dark', 'light'] as const) {
  test(`a conversation kept together: the frame, the open mail in place, one mail archived alone (${theme})`, async ({
    page,
  }) => {
    await prepare(page, theme);
    await go(page, `${EXEMPLES}?m=${NEWEST}`);
    const frames = list(page).locator('[data-frame]');
    await expect(frames.first()).toBeVisible();
    // Header: subject and size; then the four mails of the conversation, newest first, each on its own row.
    const head = list(page).locator('[data-frame="head"]', {
      hasText: 'Réservation de la salle polyvalente',
    });
    await expect(head).toContainText('4 mails');
    await expect(reading(page).getByText(/Conversation de 4 mails entre vous/)).toBeVisible();
    await expect(reading(page).getByRole('button', { name: 'Transférer les 4 mails' })).toBeVisible();
    await expect(list(page).locator(`[data-row="${NEWEST}"]`)).toHaveAttribute('data-selected', 'true');
    await page.screenshot({ path: join(outDir, `${theme}-1-open-newest.png`) });
    await axe(page);

    // Another mail of the frame: it expands where it stands, the order of the pane does not change.
    const order = () =>
      reading(page)
        .locator('[id^="mail-"]')
        .evaluateAll((els) => els.map((e) => e.id).filter((i) => !i.endsWith('-older')));
    const before = await order();
    await list(page).locator(`[data-row="${OLDEST}"] a`).click();
    await expect(list(page).locator(`[data-row="${OLDEST}"]`)).toHaveAttribute('data-selected', 'true');
    await expect.poll(order).toEqual(before);
    await page.screenshot({ path: join(outDir, `${theme}-2-open-older.png`) });

    // « Archiver ce mail » on one mail: it leaves the list, the other three stay, and it stays readable in the pane.
    const posted: string[] = [];
    page.on('request', (r) => {
      if (r.method() === 'POST') posted.push(`${new URL(r.url()).pathname} ${r.postData() ?? ''}`);
    });
    const line = reading(page).locator(`#mail-${MARC}`);
    await line.hover();
    await line.locator('..').getByRole('button', { name: 'Archiver ce mail' }).click();
    await expect(list(page).locator(`[data-row="${MARC}"]`)).toHaveCount(0);
    for (const kept of [NEWEST, OLDEST])
      await expect(list(page).locator(`[data-row="${kept}"]`)).toHaveCount(1);
    // The list header counts the rows of its frame, the pane the whole conversation.
    await expect(head).toContainText('3 mails');
    await expect(reading(page).getByText(/Conversation de 4 mails entre vous/)).toBeVisible();
    // Where the archived mail is stays visible, hovered or not.
    await expect(reading(page).locator(`#mail-${MARC}`).getByText('Archives')).toBeVisible();
    await page.screenshot({ path: join(outDir, `${theme}-3-after-archive.png`) });
    // Held for the undo bar, then sent: that mail's id, never a thread.
    await expect
      .poll(() => posted.filter((p) => p.startsWith('/api/mail/messages/bulk-archive')).length, {
        timeout: 15_000,
      })
      .toBe(1);
    expect(posted.find((p) => p.startsWith('/api/mail/messages/bulk-archive'))).toContain(MARC);
    expect(posted.filter((p) => /thread/i.test(p))).toEqual([]);
  });

  test(`a long conversation shows its newest rows, the unread one, and « Voir les N autres » (${theme})`, async ({
    page,
  }) => {
    await prepare(page, theme);
    await go(page, EXEMPLES);
    const more = list(page).getByRole('button', { name: /^Voir les \d+ autres$/ });
    await expect(more).toBeVisible();
    await page.screenshot({ path: join(outDir, `${theme}-4-long.png`) });
    const rows = () => list(page).locator('[data-row][data-frame]').count();
    const shown = await rows();
    await more.click();
    await expect.poll(rows).toBeGreaterThan(shown);
    await expect(more).toHaveCount(0);
  });

  test(`with the setting off the list is flat again (${theme})`, async ({ page }) => {
    await prepare(page, theme, false);
    await go(page, `${EXEMPLES}?m=${NEWEST}`);
    await expect(list(page).locator(`[data-row="${NEWEST}"]`)).toBeVisible();
    await expect(list(page).locator('[data-frame]')).toHaveCount(0);
    await page.screenshot({ path: join(outDir, `${theme}-5-setting-off.png`) });
  });
}

for (const theme of ['dark', 'light'] as const) {
  test(`groups and single mails mixed in the inbox: each day once, the sent reply marked, left out of a group selection (${theme})`, async ({
    page,
  }) => {
    await prepare(page, theme);
    await go(page, `/mail/${SELFHOSTR}/INBOX`);
    const sent = list(page).locator('[data-row][data-sent]');
    await expect(sent).toContainText('Envoyé');
    await expect(sent).toContainText('Moi');
    // One heading per day: a group and a single mail follow the date of their newest mail.
    const days = await list(page)
      .getByText(/^(Aujourd’hui|Aujourd'hui|Plus anciens)$/)
      .allTextContents();
    expect(new Set(days).size).toBe(days.length);
    await page.screenshot({ path: join(outDir, `${theme}-6-mixed.png`) });
    await list(page)
      .getByRole('button', { name: /^Sélectionner les 2 mails de la conversation shadow run G3/ })
      .click();
    await expect(sent).not.toHaveAttribute('data-checked', '');
    await expect(list(page).locator('[data-row][data-checked]')).toHaveCount(2);
  });
}
