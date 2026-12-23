// An external person of an organisation (specs/api/chat.md#external-people), in three browsers on the real API: the
// administrator makes a member external, a member writes to them, they open the chat, and the administrator puts them
// in a team. What the external person's browser receives (every answer and frame of the chat) is held against the
// names it must not learn. `CHAT_SHOTS` (a folder) also writes the screenshots there.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Browser, Page } from '@playwright/test';
import { watchContract } from './contract.ts';
import { expect, test } from './fixtures.ts';
import { Mailbox } from './mailbox.ts';
import { admin, baseURL, outDir, type Stack, xhr } from './stack.ts';

const shots = process.env.CHAT_SHOTS ?? join(outDir, 'chat-external');
const PASSWORD = 'chat-external-password-0123456789';

async function shot(page: Page, name: string) {
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `${name}.png`) });
}

async function person(stack: Stack, username: string): Promise<string> {
  const made = await stack.http.post('/api/admin/users', { data: { username, password: PASSWORD } });
  expect(made.ok(), await made.text()).toBe(true);
  return (await made.json()).user.id;
}

/** A browser of its own, signed in, with everything the chat tells it. */
async function browserOf(browser: Browser, username: string) {
  const context = await browser.newContext({
    baseURL,
    locale: 'fr-CH',
    timezoneId: 'Europe/Zurich',
    colorScheme: 'dark',
    viewport: { width: 1440, height: 900 },
    extraHTTPHeaders: xhr,
  });
  const page = await context.newPage();
  const signedIn = await page.request.post('/api/auth/login', {
    data: { username, password: PASSWORD },
  });
  expect(signedIn.ok(), `sign-in of ${username}: ${signedIn.status()}`).toBe(true);
  // With a mail account: without one, the first run comes before the app.
  const mailbox = new Mailbox(page.request);
  await mailbox.addAccount();
  const contract = watchContract(page, new URL(baseURL).origin);
  const told: string[] = [];
  page.on('response', (res) => {
    if (!res.url().includes('/api/chat/')) return;
    void res.text().then(
      (text) => told.push(`${res.request().method()} ${new URL(res.url()).pathname} ${text}`),
      () => {},
    );
  });
  page.on('websocket', (ws) =>
    ws.on('framereceived', (f) => {
      const text = String(f.payload);
      if (text.includes('"chat"')) told.push(`ws ${text}`);
    }),
  );
  const close = async () => {
    await mailbox.dispose();
    await context.close();
  };
  return { page, told, contract, close };
}

const nav = (page: Page) => page.getByRole('navigation', { name: 'Discussions de l’organisation' });
const say = async (page: Page, text: string) => {
  await page.getByRole('textbox', { name: /Écrire à/ }).fill(text);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('article').getByText(text)).toBeVisible();
};

test('a member becomes external, is written to, sees nothing else, then is put in a team', async ({
  page: root,
  stack,
  mailbox: _,
  browser,
}) => {
  const users = (await (await stack.http.get('/api/admin/users')).json()).users as Array<{
    id: string;
    username: string;
  }>;
  const rootId = users.find((u) => u.username === admin.username)?.id as string;
  const lea = await person(stack, 'lea');
  const marc = await person(stack, 'marc');
  const sophie = await person(stack, 'sophie');
  const { org } = await (
    await stack.http.post('/api/admin/chat/orgs', { data: { name: 'Atelier Martin' } })
  ).json();
  for (const [id, role] of [
    [rootId, 'admin'],
    [lea, 'member'],
    [marc, 'member'],
    [sophie, 'member'],
  ]) {
    const put = await stack.http.put(`/api/admin/chat/orgs/${org.id}/members/${id}`, { data: { role } });
    expect(put.ok()).toBe(true);
  }
  const team = async (name: string, memberIds: string[]) =>
    (await (await stack.http.post('/api/chat/teams', { data: { name, memberIds } })).json()).team
      .id as string;
  const general = await team('general', [rootId, lea, marc, sophie]);
  await team('direction', [rootId, marc]);
  await team('chantier', [rootId, lea]);
  await stack.http.post(`/api/chat/conversations/${general}/messages`, {
    data: { text: 'Bonjour tout le monde' },
  });

  // Sophie is a member with the chat open when it happens.
  const s = await browserOf(browser, 'sophie');
  await s.page.goto('/chat');
  await expect(nav(s.page).getByRole('link', { name: /general/ })).toBeVisible();
  await shot(s.page, '01-sophie-membre');

  await root.goto('/settings/admin/chat');
  await root.getByRole('link', { name: /Atelier Martin/ }).click();
  const role = root.getByRole('combobox', { name: 'Rôle de sophie' });
  await role.selectOption('external');
  const confirm = root.getByRole('alertdialog');
  await expect(confirm).toContainText('retirée de tous les salons');
  await shot(root, '02-admin-confirmation');
  s.told.length = 0;
  await confirm.getByRole('button', { name: 'Passer en externe' }).click();
  await expect(role).toHaveValue('external');
  await shot(root, '03-admin-role-externe');

  // Her open page follows by itself: no team, no list of them, nothing that says why.
  await expect(s.page.getByRole('heading', { level: 1, name: 'Aucune conversation' })).toBeVisible();
  await expect(nav(s.page).getByText('Salons')).toHaveCount(0);
  await expect(s.page.locator('[data-create]')).toHaveCount(0);
  await shot(s.page, '04-sophie-externe-vide');

  // Léa finds her in the people, with the mark, and writes to her.
  const l = await browserOf(browser, 'lea');
  await l.page.goto('/chat');
  await l.page.locator('[data-create]').click();
  await l.page.getByRole('menuitem', { name: 'Nouveau message' }).click();
  const option = l.page.getByRole('option', { name: /sophie/ });
  await expect(option).toContainText('Externe');
  await shot(l.page, '05-lea-choisit-sophie');
  await option.click();
  await expect(l.page.getByRole('heading', { level: 1, name: 'sophie' })).toBeVisible();
  await say(l.page, 'Bonjour Sophie, voici le devis.');
  await expect(
    l.page.getByRole('banner').or(l.page.locator('header')).getByText('Externe').first(),
  ).toBeVisible();
  await expect(nav(l.page).getByText('Externe')).toBeVisible();

  // It reaches her without a reload; she answers, and may only write to Léa.
  await expect(s.page.getByRole('article').getByText('voici le devis')).toBeVisible();
  await say(s.page, 'Merci Léa, je regarde.');
  await shot(s.page, '06-sophie-conversation');
  await s.page.locator('[data-create]').click();
  await expect(s.page.getByRole('menuitem')).toHaveText(['Nouveau message']);
  await s.page.getByRole('menuitem', { name: 'Nouveau message' }).click();
  await expect(s.page.getByRole('option')).toHaveCount(1);
  await expect(s.page.getByRole('option')).toContainText('lea');
  await shot(s.page, '07-sophie-nouveau-message');
  await s.page.getByRole('button', { name: 'Fermer' }).click();
  await s.page.reload();
  await expect(s.page.getByRole('article').getByText('je regarde')).toBeVisible();
  expect(await s.page.locator('body').innerText()).not.toMatch(/extern|Salons|direction|chantier|marc/i);

  await l.page.getByRole('button', { name: 'sophie', exact: true }).first().click();
  await expect(l.page.getByRole('dialog', { name: 'sophie' })).toContainText('Externe');
  await shot(l.page, '08-lea-carte-de-sophie');
  await l.page.keyboard.press('Escape');

  // Everything her browser was told while she was external and in no team.
  const alone = s.told.join('\n');
  expect(alone.length).toBeGreaterThan(0);
  expect(alone).not.toMatch(/external|direction|chantier|general|marc/i);
  for (const id of [marc, rootId]) expect(alone).not.toContain(id);

  // The administrator puts her in one team: it comes to her by itself, and only that one.
  await root.goto('/chat');
  await nav(root)
    .getByRole('link', { name: /chantier/ })
    .click();
  await root.getByRole('heading', { level: 1, name: 'chantier' }).waitFor();
  await root
    .getByRole('button', { name: /Réglages de l’équipe|Réglages du salon|Paramètres/ })
    .first()
    .click();
  await root.getByRole('button', { name: 'Modifier l’équipe' }).click();
  await root.getByRole('combobox', { name: 'Membres de l’équipe' }).fill('sophie');
  await expect(root.getByRole('option', { name: /sophie/ })).toContainText('Externe');
  await shot(root, '09-admin-ajoute-au-salon');
  await root.getByRole('option', { name: /sophie/ }).click();
  await root.getByRole('button', { name: 'Enregistrer', exact: true }).click();
  await nav(s.page)
    .getByRole('link', { name: /chantier/ })
    .click();
  await expect(s.page.getByRole('heading', { level: 1, name: 'chantier' })).toBeVisible();
  await say(s.page, 'Me voilà.');
  await expect(nav(s.page).getByRole('link', { name: /direction|general/ })).toHaveCount(0);
  await shot(s.page, '10-sophie-dans-le-salon');
  const all = s.told.join('\n');
  expect(all).not.toMatch(/external|direction|general|marc/i);
  expect(all).not.toContain(marc);
  await nav(l.page)
    .getByRole('link', { name: /chantier/ })
    .click();
  await expect(l.page.getByRole('article').getByText('Me voilà.')).toBeVisible();
  await shot(l.page, '11-lea-voit-sophie-dans-le-salon');
  for (const [b, name] of [
    [l, '12-lea-clair'],
    [s, '13-sophie-clair'],
  ] as const) {
    await b.page.evaluate(() => {
      document.documentElement.dataset.theme = 'light';
    });
    await shot(b.page, name);
  }

  for (const b of [s, l]) {
    expect(await b.contract.drifts()).toEqual([]);
    await b.close();
  }
});
