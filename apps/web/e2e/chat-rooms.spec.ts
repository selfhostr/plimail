// Voice rooms (specs/api/chat-rooms.md) in a real Chromium against the mock server and its fake media
// (src/mocks/chatRooms.ts, src/rooms/fakeEngine.ts): the section of the left column, joining, the call panel
// on every other screen, the menus, the tiles, a share, the dialog, the errors, at desktop and phone width, in both themes.
// `ROOMS_SHOTS` (a folder) is where the screenshots go.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';

const NOW = new Date('2026-12-17T10:00:00+01:00');
const ATELIER = '00000000-0000-4000-8000-000000007101';
const DIRECTION = '00000000-0000-4000-8000-000000007103';
const shots = process.env.ROOMS_SHOTS ?? join(import.meta.dirname, '..', 'test-results', 'rooms');

type MockRooms = {
  come(room: string, userId: string, muted?: boolean, sharing?: boolean): void;
  patch(userId: string, patch: Record<string, unknown>): void;
  close(reason: string): void;
  failNextJoin(status: number, code: string): void;
};

async function start(page: Page, light: boolean, extra: Record<string, string> = {}) {
  await page.clock.setFixedTime(NOW);
  await page.addInitScript(
    ({ light, extra }) => {
      if (light) {
        localStorage.setItem('plimail.mock.theme', 'light');
        localStorage.setItem('plimail.theme', 'light');
      }
      for (const [k, v] of Object.entries(extra)) localStorage.setItem(k, v);
    },
    { light, extra },
  );
}

async function shot(page: Page, name: string) {
  mkdirSync(shots, { recursive: true });
  await page.mouse.move(0, 0);
  await page.screenshot({ path: join(shots, `${name}.png`) });
}

const mock = <T>(page: Page, fn: (m: MockRooms) => T) =>
  page.evaluate(`(${fn.toString()})(window.__mockRooms)`) as Promise<T>;

for (const light of [false, true]) {
  const theme = light ? 'light' : 'dark';

  test(`talks in a room, keeps the call over the mail, shares a screen (${theme})`, async ({ page }) => {
    await start(page, light);
    await page.goto('/chat');
    const nav = page.getByRole('list', { name: 'Salons vocaux' });
    await expect(nav).toBeVisible();
    await expect(nav.getByText('Théo Rossier')).toBeVisible();
    await expect(nav.getByText('0 sur 4')).toBeVisible();
    await expect(nav.getByRole('img', { name: 'Réservé aux membres' })).toBeVisible();
    await shot(page, `nav-${theme}`);

    await nav.getByRole('link', { name: /Atelier/ }).click();
    const bar = page.getByRole('region', { name: 'Appel en cours' });
    const controls = page.getByRole('group', { name: 'Appel en cours' });
    await expect(controls).toBeVisible();
    // The room's own view carries the controls: no second panel.
    await expect(bar).toBeHidden();
    const tiles = page.getByRole('list', { name: 'Participants' });
    await expect(tiles.getByText('Théo Rossier')).toBeVisible();
    await mock(page, (m) => m.patch('00000000-0000-4000-8000-000000000901', { speaking: true }));
    await mock(page, (m) => m.come('Atelier', '00000000-0000-4000-8000-000000000903', true));
    await shot(page, `call-${theme}`);

    // Keyboard: the controls are buttons with a state.
    const mute = controls.getByRole('button', { name: 'Couper le micro' });
    await mute.hover();
    await expect(page.getByRole('tooltip')).toHaveText('Couper le micro');
    await mute.focus();
    await page.keyboard.press('Enter');
    await expect(controls.getByRole('button', { name: 'Réactiver le micro' })).toBeVisible();

    // The call outlives the page: the mail opens, the panel is there.
    await page
      .getByRole('link', { name: /Courrier|Mail/ })
      .first()
      .click();
    await expect(page).toHaveURL(/\/mail/);
    await expect(bar).toBeVisible();
    await expect(bar.getByText('Connecté')).toBeVisible();
    await shot(page, `call-over-mail-${theme}`);
    await bar.getByRole('link', { name: /Atelier/ }).click();
    await expect(page).toHaveURL(/room=/);
    await expect(bar).toBeHidden();
    await controls.getByRole('button', { name: 'Quitter le salon' }).click();
    await expect(controls).toBeHidden();

    // A share: the big view, then back.
    await page.goto(`/chat?room=${ATELIER}`);
    await page.getByRole('button', { name: 'Rejoindre' }).click();
    await expect(controls).toBeVisible();
    await controls.getByRole('button', { name: 'Partager l’écran' }).click();
    const shares = page.getByRole('region', { name: 'Écrans partagés' });
    await expect(shares.getByText('Votre écran')).toBeVisible();
    await mock(page, (m) => m.come('Atelier', '00000000-0000-4000-8000-000000000901', false, true));
    await expect(shares.getByText('Écran de Théo Rossier')).toBeVisible();
    await expect(shares.getByRole('button', { name: 'Afficher l’écran de Noé' })).toBeVisible();
    await shot(page, `share-${theme}`);
    await controls.getByRole('button', { name: 'Arrêter le partage' }).click();
    await expect(shares.getByText('Votre écran')).toBeHidden();

    await controls.getByRole('button', { name: 'Quitter le salon' }).click();
    await expect(controls).toBeHidden();
  });

  test(`the call panel is at the same place on every screen, and the menus (${theme})`, async ({ page }) => {
    await start(page, light, { 'plimail.mock.bots': '1' });
    await page.goto('/chat');
    const rooms = page.getByRole('list', { name: 'Salons vocaux' });
    await rooms.getByRole('link', { name: /Atelier/ }).click();
    const panel = page.getByRole('region', { name: 'Appel en cours' });
    await expect(page.getByRole('group', { name: 'Appel en cours' })).toBeVisible();
    await mock(page, (m) => m.patch('00000000-0000-4000-8000-000000000901', { speaking: true }));
    await mock(page, (m) => m.come('Atelier', '00000000-0000-4000-8000-000000000903'));

    // Muting and speaking move nothing in the column.
    const people = rooms.getByRole('listitem').filter({ hasText: 'Atelier' }).getByRole('listitem');
    const places = async () =>
      Promise.all(
        (await people.all()).map(async (p) => [
          (await p.innerText()).split('\n')[0],
          (await p.boundingBox())?.y,
        ]),
      );
    await expect(people).toHaveCount(4);
    const before = await places();
    await mock(page, (m) =>
      m.patch('00000000-0000-4000-8000-000000000901', { speaking: false, muted: true }),
    );
    await page.getByRole('button', { name: 'Couper le micro' }).click();
    await expect(people.getByRole('img', { name: 'Micro coupé' })).toHaveCount(3);
    expect(await places()).toEqual(before);
    await page.getByRole('button', { name: 'Réactiver le micro' }).click();
    await mock(page, (m) =>
      m.patch('00000000-0000-4000-8000-000000000901', { speaking: true, muted: false }),
    );
    await shot(page, `room-${theme}`);

    // A person: from the column by a click, from the tile by a right click.
    await people.getByRole('button', { name: /Théo Rossier/ }).click();
    await expect(page.getByRole('slider', { name: 'Volume de Théo Rossier' })).toBeVisible();
    await shot(page, `menu-person-${theme}`);
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Actions pour Théo Rossier' }).click({ button: 'right' });
    await expect(page.getByRole('menuitem', { name: 'Déconnecter du salon' })).toBeVisible();
    await shot(page, `menu-tile-${theme}`);
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Micro et haut-parleurs' }).click();
    await expect(page.getByRole('dialog', { name: 'Micro et haut-parleurs' })).toBeVisible();
    await shot(page, `devices-${theme}`);
    await page.keyboard.press('Escape');
    await rooms.getByRole('link', { name: /Détente/ }).click({ button: 'right' });
    await expect(page.getByRole('menuitem', { name: 'Supprimer le salon' })).toBeVisible();
    await shot(page, `menu-room-${theme}`);
    await page.keyboard.press('Escape');

    await page.getByRole('link', { name: /général/ }).click();
    await expect(panel).toBeVisible();
    await shot(page, `general-${theme}`);
    const place = await panel.boundingBox();
    await page
      .getByRole('list', { name: 'Personnes' })
      .getByRole('link', { name: /Claire/ })
      .click({ button: 'right' });
    await expect(page.getByRole('menuitem', { name: 'Envoyer un message' })).toBeVisible();
    await shot(page, `menu-people-${theme}`);
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Nouveau', exact: true }).click();
    await shot(page, `menu-new-${theme}`);
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: /Profil et réglages/ }).click();
    await expect(page.getByRole('menuitem', { name: 'Contacts' })).toBeVisible();
    await shot(page, `menu-profile-${theme}`);
    await page.keyboard.press('Escape');

    // The same place, and in reach, on every screen; over the settings too, whose window covers the column.
    for (const [path, name] of [
      ['/mail', 'mail'],
      ['/calendar', 'calendar'],
      ['/contacts', 'contacts'],
      ['/settings/general', 'settings'],
    ] as const) {
      await page.evaluate((to) => {
        history.pushState({}, '', to);
        dispatchEvent(new PopStateEvent('popstate'));
      }, path);
      await expect(page).toHaveURL(new RegExp(path));
      await expect(panel.last()).toBeVisible();
      await page.mouse.move(700, 5);
      await page.waitForTimeout(400);
      await shot(page, `over-${name}-${theme}`);
      // The settings window draws it again at the same place: the one beneath is out of reach.
      const mine =
        name === 'settings'
          ? page.getByRole('dialog').getByRole('region', { name: 'Appel en cours' })
          : panel;
      const here = await mine.boundingBox();
      expect([here?.x, (here?.y ?? 0) + (here?.height ?? 0)]).toEqual([
        place?.x,
        (place?.y ?? 0) + (place?.height ?? 0),
      ]);
      await mine.getByRole('button', { name: 'Couper le micro' }).click();
      await mine.getByRole('button', { name: 'Réactiver le micro' }).click();
      await expect(page).toHaveURL(new RegExp(path));
    }
  });

  test(`the call panel in a folded column (${theme})`, async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 720 });
    await start(page, light);
    await page.goto(`/chat?room=${ATELIER}`);
    await page.getByRole('button', { name: 'Rejoindre' }).click();
    const panel = page.getByRole('region', { name: 'Appel en cours' });
    await expect(page.getByRole('group', { name: 'Appel en cours' })).toBeVisible();
    await shot(page, `folded-room-${theme}`);
    await page
      .getByRole('link', { name: /Courrier|Mail/ })
      .first()
      .click();
    await expect(panel).toBeVisible();
    await panel.getByRole('button', { name: 'Couper le micro' }).click();
    await shot(page, `folded-${theme}`);
    await mock(page, (m) => m.close('removed'));
    await expect(panel.getByText(/retiré du salon/)).toBeVisible();
    await shot(page, `folded-failed-${theme}`);
    await panel.getByRole('button', { name: 'Fermer' }).click();
    await expect(panel).toBeHidden();
  });

  test(`the dialog of a room (${theme})`, async ({ page }) => {
    await start(page, light);
    await page.goto('/chat');
    await page.getByRole('button', { name: 'Nouveau', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Nouveau salon vocal' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Nom du salon').fill('Projet');
    await dialog.getByRole('radio', { name: /Caché/ }).check();
    await shot(page, `dialog-${theme}`);
    await dialog.getByRole('button', { name: 'Créer' }).click();
    await expect(
      page.getByRole('list', { name: 'Salons vocaux' }).getByRole('link', { name: /Projet/ }),
    ).toBeVisible();
  });
}

test('says what went wrong, and what is left of the call', async ({ page }) => {
  await start(page, false, { 'plimail.mock.micDenied': '1' });
  await page.goto(`/chat?room=${ATELIER}`);
  await page.getByRole('button', { name: 'Rejoindre' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Micro refusé' }).first()).toBeVisible();
  await shot(page, 'notice-mic');
  // A manager removes the caller.
  await mock(page, (m) => m.close('removed'));
  await expect(page.getByRole('alert')).toContainText('retiré du salon');
  await shot(page, 'removed');
  // Away from the room, the panel says it too, and closes.
  await page
    .getByRole('link', { name: /Courrier|Mail/ })
    .first()
    .click();
  await page.getByRole('region', { name: 'Appel en cours' }).getByRole('button', { name: 'Fermer' }).click();
  await expect(page.getByRole('region', { name: 'Appel en cours' })).toBeHidden();
});

test('a full room, and a room the caller may not enter', async ({ page }) => {
  await start(page, false);
  await page.goto(`/chat?room=${ATELIER}`);
  await expect(page.getByRole('button', { name: 'Rejoindre' })).toBeVisible();
  await mock(page, (m) => m.failNextJoin(409, 'chat_room_full'));
  await page.getByRole('button', { name: 'Rejoindre' }).click();
  await expect(page.getByRole('alert')).toContainText('Le salon est plein.');
  await page.goto(`/chat?room=${DIRECTION}`);
  await expect(page.getByRole('button', { name: 'Rejoindre' })).toHaveCount(0);
  await expect(page.getByText('Réservé aux membres').first()).toBeVisible();
});

for (const size of [
  { width: 1440, height: 900 },
  { width: 1280, height: 720 },
]) {
  test(`a share and the people fit the view at ${size.width}x${size.height}`, async ({ page }) => {
    await page.setViewportSize(size);
    await start(page, false);
    await page.goto(`/chat?room=${ATELIER}`);
    await page.getByRole('button', { name: 'Rejoindre' }).click();
    const controls = page.getByRole('group', { name: 'Appel en cours' });
    await controls.getByRole('button', { name: 'Partager l’écran' }).click();
    await mock(page, (m) => m.come('Atelier', '00000000-0000-4000-8000-000000000901', false, true));
    const strip = page
      .getByRole('region', { name: 'Écrans partagés' })
      .getByRole('list', { name: 'Participants' });
    await expect(strip.getByText('Claire Dubois')).toBeVisible();
    await expect(strip.getByText('Noé')).toBeVisible();
    const box = await strip.boundingBox();
    const dock = await controls.boundingBox();
    expect(box && dock && box.y + box.height <= dock.y + 1).toBe(true);
    expect(box && box.y + box.height <= size.height).toBe(true);
    await shot(page, `share-fit-${size.width}`);
  });
}

test.describe('at phone width', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  for (const light of [false, true]) {
    const theme = light ? 'light' : 'dark';
    test(`the room view (${theme})`, async ({ page }) => {
      await start(page, light);
      await page.goto(`/chat?room=${ATELIER}`);
      await page.getByRole('button', { name: 'Rejoindre' }).click();
      await expect(page.getByRole('group', { name: 'Appel en cours' })).toBeVisible();
      await expect(page.getByRole('list', { name: 'Participants' })).toBeVisible();
      await shot(page, `mobile-call-${theme}`);
      // Nothing runs off the screen sideways.
      const wide = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
      expect(wide).toBe(false);
      await page
        .getByRole('group', { name: 'Appel en cours' })
        .getByRole('button', { name: 'Partager l’écran' })
        .click();
      await expect(page.getByRole('region', { name: 'Écrans partagés' })).toBeVisible();
      await shot(page, `mobile-share-${theme}`);
    });
  }

  test('no share button where the browser cannot capture a screen', async ({ page }) => {
    await start(page, false);
    await page.addInitScript(() => {
      Object.defineProperty(navigator.mediaDevices, 'getDisplayMedia', { value: undefined });
    });
    await page.goto(`/chat?room=${ATELIER}`);
    await page.getByRole('button', { name: 'Rejoindre' }).click();
    await expect(page.getByRole('group', { name: 'Appel en cours' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Partager l’écran' })).toHaveCount(0);
  });
});
