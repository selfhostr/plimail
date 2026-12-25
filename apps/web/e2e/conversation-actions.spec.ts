// A whole conversation acted on from its header, in a real browser on the MSW mailbox, with the conversations kept
// together. The G3 conversation has three mails: two in the inbox of the selfhostr account and the reply in Sent. The
// header's gesture names the two inbox mails by their own ids, never the thread; the reply is left alone; the undo bar
// takes everything back unsent. A mail row, on the other hand, acts on that mail only (conversations-together.spec.ts).
import { expect, type Page, test } from '@playwright/test';

const NOW = new Date('2026-11-30T12:00:00+01:00');
const SELFHOSTR = '00000000-0000-4000-8000-000000000102';
const folderPath = (folder: string) => `/mail/${SELFHOSTR}/${folder}`;
const ids = [7001, 7003].map((n) => `00000000-0000-4000-8000-00000000${n}`);

const list = (page: Page) => page.getByRole('region', { name: 'Liste des mails' });
const head = (page: Page) => list(page).locator('[data-frame="head"]', { hasText: 'shadow run G3' });
const rowOf = (page: Page, id: string) => list(page).locator(`[data-row="${id}"]`);

/** Another folder without a reload: the mock mailbox lives with the page. */
async function go(page: Page, path: string) {
  await page.evaluate((to) => {
    history.pushState({}, '', to);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }, path);
}

/** « Regrouper les mails par conversation » on, as a user does it, once the preferences are in. */
async function together(page: Page) {
  await page.clock.setFixedTime(NOW);
  await page.goto('/settings/general');
  await page
    .getByRole('navigation', { name: 'Sections des réglages' })
    .getByRole('link', { name: 'Courrier' })
    .click();
  await page.waitForLoadState('networkidle');
  const keep = page.getByRole('switch', { name: 'Regrouper les mails par conversation' });
  await expect(keep).not.toBeChecked();
  await keep.click();
  await expect(keep).toBeChecked();
  await page.waitForLoadState('networkidle');
  await go(page, folderPath('INBOX'));
  await expect(head(page)).toBeVisible();
}

const watch = (page: Page) => {
  const posted: { path: string; body: unknown }[] = [];
  page.on('request', (r) => {
    if (r.method() === 'POST') posted.push({ path: new URL(r.url()).pathname, body: r.postDataJSON() });
  });
  return posted;
};

test('« Archiver la sélection » on the header of a conversation takes its inbox mails by id, and only those', async ({
  page,
}) => {
  const posted = watch(page);
  await together(page);
  await head(page)
    .getByRole('button', { name: /^Sélectionner les 2 mails de la conversation/ })
    .click();
  await list(page).getByRole('button', { name: 'Archiver la sélection' }).click();
  for (const id of ids) await expect(rowOf(page, id)).toHaveCount(0);

  // Taken back from the undo bar: the rows are there again and nothing reached the server.
  await page.getByRole('button', { name: 'Annuler', exact: true }).click();
  for (const id of ids) await expect(rowOf(page, id)).toBeVisible();
  expect(posted.filter((p) => p.path.includes('/threads/') || p.path.includes('bulk-'))).toEqual([]);

  // Let go: one request, the ids of the two inbox mails, never the thread.
  await head(page)
    .getByRole('button', { name: /^Sélectionner les 2 mails de la conversation/ })
    .click();
  const sent = page.waitForRequest((r) => new URL(r.url()).pathname === '/api/mail/messages/bulk-archive', {
    timeout: 20_000,
  });
  await list(page).getByRole('button', { name: 'Archiver la sélection' }).click();
  await page.mouse.move(700, 450);
  const body = (await sent).postDataJSON() as { ids: string[] };
  expect([...body.ids].sort()).toEqual(ids);
  expect(posted.some((p) => p.path.includes('/threads/'))).toBe(false);

  // The reply in Sent did not move.
  await go(page, folderPath('Sent'));
  await expect(rowOf(page, '00000000-0000-4000-8000-000000007002')).toBeVisible();
});

test('dragging the header of a conversation onto a folder moves its inbox mails by id, and Annuler takes them back unsent', async ({
  page,
}) => {
  const posted = watch(page);
  await together(page);
  const target = page.locator(`nav a[href="${folderPath('Archive')}"]`);

  await head(page).dragTo(target);
  for (const id of ids) await expect(rowOf(page, id)).toHaveCount(0);
  await page.getByRole('button', { name: 'Annuler', exact: true }).click();
  for (const id of ids) await expect(rowOf(page, id)).toBeVisible();
  expect(posted.filter((p) => p.path.includes('/threads/') || p.path.includes('bulk-'))).toEqual([]);

  const sent = page.waitForRequest((r) => new URL(r.url()).pathname === '/api/mail/messages/bulk-move', {
    timeout: 20_000,
  });
  await head(page).dragTo(target);
  await page.mouse.move(700, 450);
  const body = (await sent).postDataJSON() as { ids: string[]; folder: string };
  expect({ ids: [...body.ids].sort(), folder: body.folder }).toEqual({ ids, folder: 'Archive' });
  expect(posted.some((p) => p.path.includes('/threads/'))).toBe(false);
});
