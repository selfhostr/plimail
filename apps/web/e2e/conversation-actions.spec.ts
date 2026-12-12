// Archive and delete of a conversation row in a real browser, on the MSW mailbox. The G3 conversation has three
// mails: two in the inbox of the selfhostr account and the reply in Sent. The row's action names the thread and the
// folder, the server moves both inbox mails, the reply stays in Sent, the undo bar takes everything back unsent, and
// once sent the conversation does not come back in the inbox with its older mail.
import { expect, type Page, test } from '@playwright/test';

const NOW = new Date('2026-11-30T12:00:00+01:00');
const SELFHOSTR = '00000000-0000-4000-8000-000000000102';
const folderPath = (folder: string) => `/mail/${SELFHOSTR}/${folder}`;
const G3 = /shadow run G3/;

function list(page: Page) {
  return page.getByRole('region', { name: 'Liste des mails' });
}

/** Another folder without a reload: the mock mailbox lives with the page. */
async function go(page: Page, path: string) {
  await page.evaluate((to) => {
    history.pushState({}, '', to);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }, path);
}

const actions = [
  { button: 'Archiver', toast: 'Mail archivé.', route: '/api/mail/threads/archive', folder: 'Archive' },
  {
    button: 'Supprimer',
    toast: 'Mail mis à la corbeille.',
    route: '/api/mail/threads/trash',
    folder: 'Trash',
  },
] as const;

for (const a of actions) {
  test(`« ${a.button} » on a conversation of three mails takes its two inbox mails, and only those`, async ({
    page,
  }) => {
    const posted: string[] = [];
    page.on('request', (r) => {
      if (r.method() === 'POST') posted.push(new URL(r.url()).pathname);
    });
    await page.clock.setFixedTime(NOW);
    await page.goto(folderPath('INBOX'));
    const row = list(page).getByRole('link', { name: /shadow run G3, Conversation de 3 mails/ });
    await row.click();
    const reading = page.getByRole('region', { name: 'Lecture' });
    await expect(reading.getByRole('navigation', { name: 'Mails de cette conversation' })).toBeVisible();

    // Taken back from the undo bar: the row is there again and nothing reached the server.
    await reading.getByRole('button', { name: a.button, exact: true }).click();
    await expect(page.getByText(a.toast)).toBeVisible();
    await expect(list(page).getByRole('link', { name: G3 })).toHaveCount(0);
    await page.getByRole('button', { name: 'Annuler', exact: true }).click();
    await expect(row).toBeVisible();
    expect(posted.filter((p) => p.startsWith('/api/mail/threads/') || p.includes('bulk-'))).toEqual([]);

    // Let go: one request for the conversation, by its thread and folder.
    await row.click();
    const sent = page.waitForRequest((r) => new URL(r.url()).pathname === a.route, { timeout: 20_000 });
    await reading.getByRole('button', { name: a.button, exact: true }).click();
    await page.mouse.move(700, 450);
    expect((await sent).postDataJSON()).toEqual({
      threads: [{ threadId: '<g3@selfhostr.test>', folder: 'INBOX', accountId: SELFHOSTR }],
    });
    await expect(list(page).getByRole('link', { name: G3 })).toHaveCount(0);

    // Both inbox mails are in the destination, as one row.
    await go(page, folderPath(a.folder));
    await expect(list(page).getByRole('link', { name: G3 })).toHaveCount(1);

    // The reply in Sent did not move, and the inbox does not show the conversation again.
    await go(page, folderPath('Sent'));
    await expect(list(page).getByRole('link', { name: G3 })).toHaveCount(1);
    await go(page, folderPath('INBOX'));
    await expect(list(page).getByRole('link').first()).toBeVisible();
    await expect(list(page).getByRole('link', { name: G3 })).toHaveCount(0);
    expect(posted.filter((p) => p.includes('bulk-'))).toEqual([]);
  });
}

test('dragging a conversation onto a folder moves all its inbox mails, and Annuler takes them back unsent', async ({
  page,
}) => {
  const posted: string[] = [];
  page.on('request', (r) => {
    if (r.method() === 'POST') posted.push(new URL(r.url()).pathname);
  });
  await page.clock.setFixedTime(NOW);
  await page.goto(folderPath('INBOX'));
  const row = list(page).getByRole('link', { name: /shadow run G3, Conversation de 3 mails/ });
  await expect(row).toBeVisible();
  const target = page.locator(`nav a[href="${folderPath('Archive')}"]`);

  await row.dragTo(target);
  await expect(list(page).getByRole('link', { name: G3 })).toHaveCount(0);
  await page.getByRole('button', { name: 'Annuler', exact: true }).click();
  await expect(row).toBeVisible();
  expect(posted.filter((p) => p.startsWith('/api/mail/threads/') || p.includes('bulk-'))).toEqual([]);

  const sent = page.waitForRequest((r) => new URL(r.url()).pathname === '/api/mail/threads/move', {
    timeout: 20_000,
  });
  await row.dragTo(target);
  await page.mouse.move(700, 450);
  expect((await sent).postDataJSON()).toEqual({
    threads: [{ threadId: '<g3@selfhostr.test>', folder: 'INBOX', accountId: SELFHOSTR }],
    folder: 'Archive',
  });

  await go(page, folderPath('Archive'));
  await expect(list(page).getByRole('link', { name: G3 })).toHaveCount(1);
  await go(page, folderPath('Sent'));
  await expect(list(page).getByRole('link', { name: G3 })).toHaveCount(1);
  expect(posted.filter((p) => p.includes('bulk-'))).toEqual([]);
});
