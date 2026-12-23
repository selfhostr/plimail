// Discussions (team chat v1) on the mock server (src/mocks/chat.ts): the app icon, a team with its webhook cards,
// sending with Enter and a new line with Shift+Enter, the unread counters, a live message from someone else, a
// new webhook's address shown once, the instance admin's organisations, and screenshots in dark and light.
// `CHAT_SHOTS` (a folder) also writes the screenshots there.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';

const NOW = new Date('2026-12-17T10:00:00+01:00');
const SUPPORT = '00000000-0000-4000-8000-000000007101';
const GENERAL = '00000000-0000-4000-8000-000000007102';
const shots = process.env.CHAT_SHOTS ?? join(import.meta.dirname, '..', 'test-results', 'chat');

async function start(page: Page, opts: { light?: boolean; noChat?: boolean } = {}) {
  await page.clock.setFixedTime(NOW);
  await page.addInitScript(
    ({ light, noChat }) => {
      if (light) {
        localStorage.setItem('plimail.mock.theme', 'light');
        localStorage.setItem('plimail.theme', 'light');
      }
      if (noChat) localStorage.setItem('plimail.mock.chatOff', '1');
    },
    { light: !!opts.light, noChat: !!opts.noChat },
  );
}

async function shot(page: Page, name: string) {
  mkdirSync(shots, { recursive: true });
  await page.mouse.move(0, 899);
  await page.screenshot({ path: join(shots, `${name}.png`) });
}

const apps = (page: Page) => page.getByRole('navigation', { name: 'Applications' });

test('a user in no organisation sees no Discussions', async ({ page }) => {
  await start(page, { noChat: true });
  await page.goto('/mail');
  await expect(apps(page).getByRole('link', { name: 'Agenda' })).toBeVisible();
  await page.waitForLoadState('networkidle');
  await expect(apps(page).getByRole('link', { name: 'Discussions' })).toHaveCount(0);
  // The address alone goes back to the mail.
  await page.goto('/chat');
  await expect(page).toHaveURL(/\/mail/);
});

test('Discussions: teams, cards, sending, unread counters, live messages', async ({ page }) => {
  await start(page);
  await page.goto('/mail');
  await apps(page).getByRole('link', { name: 'Discussions' }).click();
  // The first team opens (général, by name) and is read at once: its mention of the user is highlighted.
  await expect(page).toHaveURL(new RegExp(`/chat\\?c=${GENERAL}`));
  const nav = page.getByRole('navigation', { name: 'Discussions de l’organisation' });
  await expect(page.getByRole('heading', { name: 'Atelier Martin' })).toBeVisible();
  await expect(
    page.getByRole('region', { name: '#général' }).locator('mark', { hasText: '@noe' }),
  ).toBeVisible();
  await expect(nav.getByRole('link', { name: /général/ })).not.toContainText(/\d/);
  // support has three unread webhook messages, the direct message one.
  await expect(nav.getByRole('link', { name: /support/ })).toContainText('3');
  await expect(nav.getByRole('link', { name: /Claire Dubois/ })).toContainText('1');
  await nav.getByRole('link', { name: /support/ }).click();

  const centre = page.getByRole('region', { name: '#support' });
  // The webhook cards, one per status, with their rows.
  for (const [title, status] of [
    ['Sauvegarde mail-01', 'OK'],
    ['dev VM', 'Attention'],
    ['mail-02', 'Problème'],
  ] as const) {
    const card = centre.locator('[data-status]').filter({ hasText: title });
    await expect(card).toBeVisible();
    await expect(card.getByRole('img', { name: status })).toBeVisible();
  }
  await expect(centre.getByText('91 %')).toBeVisible();
  await expect(centre.getByText('Webhook').first()).toBeVisible();

  // Enter sends; Shift+Enter goes to a new line first.
  const field = page.getByRole('textbox', { name: 'Écrire à #support' });
  await field.fill('Première ligne');
  await field.press('Shift+Enter');
  await field.pressSequentially('deuxième ligne');
  await expect(field).toHaveValue('Première ligne\ndeuxième ligne');
  await field.press('Enter');
  await expect(field).toHaveValue('');
  await expect(centre.getByText(/Première ligne\s+deuxième ligne/)).toBeVisible();

  // @ offers the members and writes the username.
  await field.pressSequentially('Merci @cl');
  await page.getByRole('option', { name: /Claire Dubois/ }).click();
  await expect(field).toHaveValue('Merci @claire ');
  await field.press('Enter');
  await expect(centre.locator('mark', { hasText: '@claire' })).toBeVisible();
  await shot(page, 'chat-dark');

  // Opening support read it; a message from someone else there, while général is open, arrives by the socket
  // and support counts it.
  await expect(nav.getByRole('link', { name: /support/ })).not.toContainText(/\d/);
  await nav.getByRole('link', { name: /général/ }).click();
  await expect(page.getByRole('region', { name: '#général' })).toBeVisible();
  await page.evaluate((id) => {
    (window as unknown as { __mockChat: { incoming: (c: string, t: string) => void } }).__mockChat.incoming(
      id,
      'Le serveur est reparti.',
    );
  }, SUPPORT);
  await expect(nav.getByRole('link', { name: /support/ })).toContainText('1');
  await nav.getByRole('link', { name: /support/ }).click();
  // Also the preview under « support » in the list: the thread is the region.
  await expect(
    page.getByRole('region', { name: '#support' }).getByText('Le serveur est reparti.'),
  ).toBeVisible();
});

test('a new webhook shows its address once, then can be revoked', async ({ page }) => {
  await start(page);
  await page.goto(`/chat?c=${SUPPORT}`);
  // The webhooks are managed from the gear of the team's header, in a folded group.
  await page.getByRole('button', { name: 'Réglages de l’équipe' }).click();
  const details = page.getByRole('dialog', { name: /Réglages de l’équipe/ });
  await details.getByText('Webhooks entrants').click();
  await expect(details.getByText('Monitoring')).toBeVisible();
  await details.getByRole('button', { name: 'Ajouter un webhook' }).click();
  await details.getByRole('textbox', { name: 'Nom du webhook' }).fill('Uptime');
  await details.getByRole('button', { name: 'Créer' }).click();
  const created = details.getByRole('status');
  await expect(created).toContainText('elle ne sera plus affichée');
  await expect(created.locator('code')).toContainText('/api/chat/hooks/plch_');
  await expect(created.getByRole('button', { name: 'Copier l’adresse' })).toBeVisible();
  await shot(page, 'chat-webhook-created');
  await created.getByRole('button', { name: 'Terminé' }).click();
  await expect(details.locator('code')).toHaveCount(0);
  await details.getByRole('button', { name: 'Révoquer Uptime' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Révoquer' }).click();
  await expect(details.getByText('Uptime')).toHaveCount(0);
});

test('an organisation admin creates a team', async ({ page }) => {
  await start(page);
  await page.goto(`/chat?c=${SUPPORT}`);
  await page.getByRole('button', { name: 'Nouvelle équipe' }).click();
  const dialog = page.getByRole('dialog', { name: 'Nouvelle équipe' });
  await dialog.getByRole('textbox', { name: 'Nom de l’équipe' }).fill('#compta');
  await dialog.getByRole('combobox').fill('Léa');
  await page.getByRole('option', { name: /Léa Monnet/ }).click();
  await dialog.getByRole('button', { name: 'Créer' }).click();
  await expect(page.getByRole('region', { name: '#compta' })).toBeVisible();
  await expect(page.getByRole('complementary').getByText('Léa Monnet')).toBeVisible();
});

test('Discussions in the light theme', async ({ page }) => {
  await start(page, { light: true });
  await page.goto(`/chat?c=${SUPPORT}`);
  await expect(
    page.getByRole('region', { name: '#support' }).getByText('Le service IMAP ne répond plus.'),
  ).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Atelier Martin' })).toBeVisible();
  await shot(page, 'chat-light');
});

for (const light of [false, true]) {
  test(`the organisations in the administration (${light ? 'light' : 'dark'})`, async ({ page }) => {
    await start(page, { light });
    await page.goto('/settings/admin/chat');
    const dialog = page.getByRole('dialog', { name: 'Organisations' });
    await dialog.getByRole('link', { name: /Atelier Martin/ }).click();
    await expect(dialog.getByRole('heading', { name: 'Atelier Martin' })).toBeVisible();
    await expect(dialog.getByText('Théo Rossier')).toBeVisible();
    await shot(page, `admin-orgs-${light ? 'light' : 'dark'}`);
  });
}

const MINE = 'C’est noté, je confirme avant ce soir.';

for (const light of [false, true]) {
  const theme = light ? 'light' : 'dark';

  test(`v2.1: edit, delete, edited and deleted messages, names in the tooltip (${theme})`, async ({
    page,
  }) => {
    await start(page, { light });
    await page.goto(`/chat?c=${GENERAL}`);
    const centre = page.getByRole('region', { name: '#général' });
    // An edited message by someone else, a deleted one, and the names of who reacted.
    await expect(centre.getByText('(modifié)')).toBeVisible();
    await expect(centre.getByText('Message supprimé')).toBeVisible();
    await expect(centre.getByRole('button', { name: /^😂 3/ })).toHaveAttribute(
      'title',
      'Théo Rossier, Claire Dubois et vous',
    );
    // Edit in place: Enter saves.
    const mine = centre.locator('[data-seq]', { hasText: MINE });
    await mine.hover();
    await mine.getByRole('button', { name: 'Modifier' }).click();
    const field = centre.getByRole('textbox', { name: 'Modifier le message' });
    await expect(field).toBeFocused();
    await shot(page, `chat-v21-edit-${theme}`);
    await field.fill('Confirmé pour ce soir.');
    await field.press('Enter');
    await expect(centre.locator('[data-seq]', { hasText: 'Confirmé pour ce soir.' })).toContainText(
      '(modifié)',
    );
    // Delete asks first.
    const edited = centre.locator('[data-seq]', { hasText: 'Confirmé pour ce soir.' });
    await edited.hover();
    await edited.getByRole('button', { name: 'Plus' }).click();
    await page.getByRole('menuitem', { name: 'Supprimer le message' }).click();
    const dialog = page.getByRole('alertdialog', { name: 'Supprimer ce message ?' });
    await expect(dialog).toBeVisible();
    await shot(page, `chat-v21-delete-${theme}`);
    await dialog.getByRole('button', { name: 'Supprimer' }).click();
    await expect(centre.getByText('Message supprimé')).toHaveCount(2);
    await shot(page, `chat-v21-deleted-${theme}`);
  });

  test(`v2.1: one profile entry in the app bar, with photo and status, on every page (${theme})`, async ({
    page,
  }) => {
    await start(page, { light });
    for (const path of ['/chat', '/mail']) {
      await page.goto(path);
      await expect(page.locator('[data-photo]')).toBeVisible();
      await expect(page.getByRole('button', { name: /Profil et réglages/ })).toHaveCount(1);
      // No second « me » at the foot of the Discussions column.
      await expect(page.getByRole('button', { name: /^Mon statut/ })).toHaveCount(0);
    }
    await page.goto('/chat');
    await expect(page.locator('[data-photo]')).toBeVisible();
    await page.getByRole('button', { name: /Profil et réglages/ }).click();
    await page.getByRole('menuitem', { expanded: false }).click();
    await expect(page.getByRole('menuitemradio', { name: 'Absent' })).toBeVisible();
    await shot(page, `chat-v21-profile-menu-${theme}`);
  });

  test(`v2.1: a search result opens in its place (${theme})`, async ({ page }) => {
    await start(page, { light });
    await page.goto(`/chat?c=${SUPPORT}`);
    await page.getByRole('searchbox', { name: 'Rechercher dans les messages' }).fill('planning');
    await page.getByRole('button', { name: /valider le planning/ }).click();
    const centre = page.getByRole('region', { name: '#général' });
    await expect(centre.getByText('valider le planning')).toBeVisible();
    await shot(page, `chat-v21-search-${theme}`);
  });

  test(`lot 4: the « Activer » bar, the profile dialog and what it shows (${theme})`, async ({ page }) => {
    await start(page, { light });
    // A headless Chrome says « denied » without asking; a browser nobody asked yet says « default ».
    await page.addInitScript(() => {
      Object.defineProperty(Notification, 'permission', { get: () => 'default' });
    });
    await page.goto(`/chat?c=${SUPPORT}`);
    // Web Push is there and nothing was asked yet: the bar offers it.
    const bar = page.getByRole('region', { name: 'Notifications de la messagerie' });
    await expect(
      bar.getByText('Recevoir les notifications de la messagerie sur cet ordinateur'),
    ).toBeVisible();
    await expect(bar.getByRole('button', { name: 'Activer' })).toBeVisible();
    await shot(page, `chat-lot4-push-bar-${theme}`);
    // The members carry their job title and status; the author's name opens a card.
    const aside = page.getByRole('complementary', { name: 'Détails de la discussion' });
    await expect(aside.getByText('🏖️ En vacances')).toBeVisible();
    await expect(aside.getByText('Gérant')).toBeVisible();
    await shot(page, `chat-lot4-members-${theme}`);
    await page.getByRole('button', { name: 'Pas maintenant' }).click();
    await page.getByRole('button', { name: /Profil et réglages/ }).click();
    await page.getByRole('button', { name: 'Définir un statut personnalisé' }).click();
    const dialog = page.getByRole('dialog', { name: 'Modifier le profil' });
    await dialog.getByLabel('Fonction').fill('Gérant de l’atelier');
    await dialog.getByRole('button', { name: 'Emoji : 🏠' }).click();
    await dialog.getByLabel('Texte du statut').fill('Télétravail jusqu’à vendredi');
    await dialog.getByLabel('Effacer le statut').selectOption({ label: 'Cette semaine' });
    await shot(page, `chat-lot4-profile-${theme}`);
    await dialog.getByRole('button', { name: 'Enregistrer' }).click();
    await expect(dialog).toHaveCount(0);
    const me = aside.getByText(/\(vous\)/).locator('xpath=ancestor::li');
    await expect(me.getByText('🏠 Télétravail jusqu’à vendredi')).toBeVisible();
    await page.getByRole('button', { name: /Profil et réglages/ }).click();
    await expect(
      page.getByRole('dialog', { name: /Profil et réglages/ }).getByText('Gérant de l’atelier'),
    ).toBeVisible();
    await shot(page, `chat-lot4-menu-${theme}`);
    await page.keyboard.press('Escape');
    await page.goto(`/chat?c=${GENERAL}`);
    await page.getByRole('button', { name: 'Théo Rossier' }).first().click();
    await expect(page.getByRole('dialog', { name: 'Théo Rossier' }).getByText('Gérant')).toBeVisible();
    await shot(page, `chat-lot4-card-${theme}`);
  });
}
