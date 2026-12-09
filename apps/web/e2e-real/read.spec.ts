// Parcours 1: sign in, the INBOX lists what the lab holds, a message opens with its body in the sandboxed
// frame of the render route, and opening it sets \Seen on the IMAP server.
import { expect, inboxLink, row, test } from './fixtures.ts';

const SANDBOX = 'allow-same-origin allow-popups allow-popups-to-escape-sandbox';

test('la boîte de réception liste les mails du serveur, et ouvrir un mail pose \\Seen sur IMAP', async ({
  page,
  mailbox,
}) => {
  const report = mailbox.mail({
    subject: 'Rapport trimestriel',
    from: 'Alice Martin <alice@example.test>',
    html: '<p>Bonjour,</p><p>Le rapport du <b>troisième trimestre</b> est prêt.</p>',
  });
  const lunch = mailbox.mail({ subject: 'Déjeuner jeudi ?', from: 'Bob <bob@example.test>', text: 'Midi ?' });
  const old = mailbox.mail({
    subject: 'Facture déjà lue',
    from: 'Compta <compta@example.test>',
    text: 'Payée.',
  });
  await mailbox.append('INBOX', old, ['\\Seen']);
  await mailbox.append('INBOX', lunch);
  await mailbox.append('INBOX', report);
  const [reportId] = await mailbox.waitListed([report, lunch, old]);

  await page.goto(`/mail/${mailbox.accountId}/INBOX`);
  for (const m of [report, lunch, old]) await expect(row(page, m.subject)).toBeVisible();
  await expect(row(page, report.subject)).toHaveAttribute('data-unread', 'true');
  await expect(row(page, old.subject)).not.toHaveAttribute('data-unread');
  await expect(inboxLink(page, '2 non lus')).toBeVisible();
  // The unified view shows the same INBOX.
  await page.goto('/mail');
  await expect(row(page, report.subject)).toBeVisible();

  await row(page, report.subject).getByRole('link').click();
  await expect(page).toHaveURL(new RegExp(`[?&]m=${reportId}`));
  const pane = page.getByRole('region', { name: 'Lecture' });
  await expect(pane.getByRole('heading', { name: report.subject })).toBeVisible();

  // The read flag reaches the server, not only the page.
  await expect
    .poll(async () =>
      (await mailbox.locate(report.messageId)).map((l) => [l.folder, l.flags.includes('\\Seen')]),
    )
    .toEqual([['INBOX', true]]);
  await expect(row(page, report.subject)).not.toHaveAttribute('data-unread');
  await expect(inboxLink(page, '1 non lu')).toBeVisible();
  // The others are untouched.
  expect((await mailbox.locate(lunch.messageId))[0]?.flags).not.toContain('\\Seen');

  // Marked unread again from the menu: \Seen leaves the server, and stays off (no second auto-read).
  await pane.getByRole('button', { name: "Plus d'actions" }).click();
  await page.getByRole('menuitem', { name: 'Marquer comme non lu' }).click();
  await expect
    .poll(async () => (await mailbox.locate(report.messageId)).map((l) => l.flags.includes('\\Seen')))
    .toEqual([false]);
  await expect(inboxLink(page, '2 non lus')).toBeVisible();
  await page.waitForTimeout(1_000);
  expect((await mailbox.locate(report.messageId))[0]?.flags).not.toContain('\\Seen');
});

// A service worker would answer the chunk request without `page.route` seeing it.
test.describe('menu pendant le chargement', () => {
  test.use({ serviceWorkers: 'block' });

  test("un menu ouvert pendant que l'assistant se charge reste ouvert", async ({ page, mailbox }) => {
    const mail = mailbox.mail({ subject: 'Menu stable', text: 'Bonjour' });
    await mailbox.append('INBOX', mail);
    const [id] = await mailbox.waitListed([mail]);
    // The assistant is a lazy chunk: slow it down so that the pane is up well before it arrives.
    await page.route('**/assets/ReadAssistant-*.js', async (route) => {
      await new Promise((r) => setTimeout(r, 2_000));
      await route.continue();
    });
    await page.goto(`/mail/${mailbox.accountId}/INBOX?m=${id}`);
    const pane = page.getByRole('region', { name: 'Lecture' });
    const more = pane.getByRole('button', { name: "Plus d'actions" });
    await more.click();
    const item = page.getByRole('menuitem', { name: /Marquer comme (non )?lu/ });
    await expect(item).toBeVisible();
    // Once the chunk has arrived the pane must not have been mounted again under the open menu.
    await expect(pane.getByRole('button', { name: 'Assistant IA' })).toBeAttached({ timeout: 10_000 });
    await expect(more).toHaveAttribute('aria-expanded', 'true');
    await expect(item).toBeVisible();
  });
});

test('le corps du mail ouvert est servi par la route de rendu dans une iframe sandbox sans scripts', async ({
  page,
  mailbox,
}) => {
  const mail = mailbox.mail({
    subject: 'Corps HTML',
    html: '<p>Le rapport du <b>troisième trimestre</b> est prêt.</p><script>parent.document.title="pwned"</script>',
  });
  await mailbox.append('INBOX', mail);
  const [id] = await mailbox.waitListed([mail]);

  await page.goto(`/mail/${mailbox.accountId}/INBOX?m=${id}`);
  const frame = page.locator('iframe[title="Contenu du mail"]');
  await expect(frame).toHaveAttribute('sandbox', SANDBOX);
  await expect(frame).toHaveAttribute('src', new RegExp(`^/api/mail/messages/${id}/render\\?`));
  await expect(
    page.frameLocator('iframe[title="Contenu du mail"]').getByText('troisième trimestre'),
  ).toBeVisible();
  await expect(page.frameLocator('iframe[title="Contenu du mail"]').locator('script')).toHaveCount(0);
  expect(await page.title()).not.toBe('pwned');
});
