// The link previews of the team chat (specs/api/chat.md#link-previews) in a real Chromium against the mock server
// (src/mocks/chat.ts), in both themes: the cards, the list kept at the bottom when they arrive, and the cross that
// takes one off. `LINK_SHOTS` (a folder) is where the screenshots go.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect as base, type Locator, type Page, test } from '@playwright/test';

// The mock's GIF is an animation the browser draws without a GPU: on a busy machine the page answers late.
const expect = base.configure({ timeout: 20_000 });

const GENERAL = '00000000-0000-4000-8000-000000007102';
const shots = process.env.LINK_SHOTS ?? join(import.meta.dirname, '..', 'test-results', 'links');

const incoming = (page: Page, text: string) =>
  page.evaluate(
    ([c, t]) =>
      (window as unknown as { __mockChat: { incoming: (c: string, t: string) => void } }).__mockChat.incoming(
        c as string,
        t as string,
      ),
    [GENERAL, text],
  );

async function shot(page: Page, name: string) {
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `${name}.png`) });
}

test.setTimeout(120_000);

/** How far the list is from its end: 0 when it is kept at the bottom. */
const fromEnd = (list: Locator) =>
  list.evaluate((el) => {
    let box: HTMLElement | null = el as HTMLElement;
    while (box && !/auto|scroll/.test(getComputedStyle(box).overflowY)) box = box.parentElement;
    return box ? Math.round(box.scrollHeight - box.scrollTop - box.clientHeight) : 1e6;
  });

test('the list stays at the bottom when something in it grows, unless the reader went up', async ({
  page,
}) => {
  await page.goto(`/chat?c=${GENERAL}`);
  const list = page.getByRole('list', { name: '#général' });
  const gif = list.getByRole('img', { name: 'GIF animé' });
  await expect(gif).toBeVisible();
  await expect.poll(() => fromEnd(list), { timeout: 20_000 }).toBeLessThanOrEqual(1);
  // As a picture that loads late, on its own, then with the event of an earlier scroll still to come.
  await gif.evaluate((el) => {
    el.style.height = '250px';
    el.style.marginBottom = '300px';
  });
  await expect.poll(() => fromEnd(list), { timeout: 20_000 }).toBeLessThanOrEqual(1);
  await gif.evaluate((el) => {
    const box = el.closest('ol')?.parentElement as HTMLElement;
    box.scrollTop -= 1;
    box.scrollTop += 1;
    el.style.marginBottom = '600px';
    box.dispatchEvent(new Event('scroll'));
  });
  await expect.poll(() => fromEnd(list), { timeout: 20_000 }).toBeLessThanOrEqual(1);

  await list.hover();
  await page.mouse.wheel(0, -400);
  await expect.poll(() => fromEnd(list), { timeout: 20_000 }).toBeGreaterThan(200);
  await incoming(page, 'Vu https://example.com/outil');
  await expect(list.getByRole('link', { name: /Rabot/ })).toBeAttached();
  expect(await fromEnd(list)).toBeGreaterThan(200);
});

for (const light of [false, true]) {
  const theme = light ? 'light' : 'dark';

  test(`link previews (${theme})`, async ({ page }) => {
    await page.addInitScript((light) => {
      if (light) {
        localStorage.setItem('plimail.mock.theme', 'light');
        localStorage.setItem('plimail.theme', 'light');
      }
    }, light);
    await page.goto(`/chat?c=${GENERAL}`);
    const list = page.getByRole('list', { name: '#général' });
    await expect(list.getByText('C’est noté, je confirme avant ce soir.')).toBeVisible();
    const box = page.getByRole('textbox', { name: /Écrire/ });

    await box.fill('La vidéo dont je parlais : https://www.youtube.com/watch?v=aqz-KE-bpKQ');
    await box.press('Enter');
    const video = list.getByRole('link', { name: /Big Buck Bunny/ });
    await expect(video.locator('img')).toBeVisible();
    await expect.poll(() => fromEnd(list), { timeout: 20_000 }).toBeLessThanOrEqual(1);
    await shot(page, `video-${theme}`);

    await incoming(page, 'Vu ce matin https://x.com/atelier/status/123?s=46');
    await expect(list.getByRole('link', { name: /Atelier Martin/ })).toBeVisible();
    await box.fill('Et le rabot : https://example.com/outil');
    await box.press('Enter');
    const tool = list.getByRole('link', { name: /Rabot/ });
    await expect(tool.locator('img')).toBeVisible();
    await expect.poll(() => fromEnd(list), { timeout: 20_000 }).toBeLessThanOrEqual(1);
    await tool.hover();
    const cross = list.getByRole('button', { name: /Retirer l’aperçu de Rabot/ });
    await expect(cross).toHaveCSS('opacity', '1');
    await shot(page, `post-small-${theme}`);

    await incoming(page, 'Un bel article https://example.com/journal/escalier');
    await expect(list.getByRole('link', { name: /Un escalier/ }).locator('img')).toBeVisible();
    await expect.poll(() => fromEnd(list), { timeout: 20_000 }).toBeLessThanOrEqual(1);
    await shot(page, `article-${theme}`);

    await cross.click();
    await expect(tool).toHaveCount(0);
    await expect(list.getByText('Et le rabot')).toBeVisible();
  });

  test(`link previews in a narrow window (${theme})`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.addInitScript((light) => {
      if (light) {
        localStorage.setItem('plimail.mock.theme', 'light');
        localStorage.setItem('plimail.theme', 'light');
      }
    }, light);
    await page.goto(`/chat?c=${GENERAL}`);
    const list = page.getByRole('list', { name: '#général' });
    await expect(list.getByText('C’est noté, je confirme avant ce soir.')).toBeVisible();
    await incoming(page, 'https://example.com/journal/escalier https://example.com/outil');
    const card = list.getByRole('link', { name: /Rabot/ });
    await expect(card.locator('img')).toBeVisible();
    await expect.poll(() => fromEnd(list), { timeout: 20_000 }).toBeLessThanOrEqual(1);
    const width = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(width).toBeLessThanOrEqual(390);
    await shot(page, `narrow-${theme}`);
  });
}

for (const theme of ['dark', 'light']) {
  test(`link previews under a post and its reply (${theme})`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1100 });
    await page.addInitScript((theme) => {
      localStorage.setItem('plimail.mock.theme', theme);
      localStorage.setItem('plimail.theme', theme);
    }, theme);
    await page.goto(`/chat?c=${GENERAL}`);
    await expect(page.getByRole('list', { name: '#général' })).toBeVisible();
    await page.evaluate(async () => {
      const post = async (path: string, body: object) =>
        (
          await fetch(path, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
          })
        ).json();
      const { teams } = await (await fetch('/api/chat/teams')).json();
      const { team } = await post('/api/chat/teams', {
        name: 'lectures',
        memberIds: teams[0].memberIds,
        posts: true,
      });
      const { message } = await post(`/api/chat/conversations/${team.id}/messages`, {
        title: 'À lire avant lundi',
        text: 'Un bel article, à lire en entier : https://example.com/journal/escalier',
      });
      await post(`/api/chat/conversations/${team.id}/messages`, {
        parentId: message.id,
        text: 'Et l’outil dont il parle https://example.com/outil',
      });
    });
    // The mock server lives in the page, which is not loaded again: a message makes it read the rooms again.
    await incoming(page, 'Nouveau salon');
    await page.getByRole('link', { name: /lectures/ }).click();
    await page.getByRole('button', { name: /^À lire avant lundi/ }).click();
    await expect(page.getByRole('link', { name: /Un escalier/ }).locator('img')).toBeVisible();
    await expect(page.getByRole('link', { name: /Rabot/ }).locator('img')).toBeVisible();
    await shot(page, `post-${theme}`);
    await expect(page.getByRole('textbox', { name: 'Répondre', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Modifier le post' }).click();
    const cancel = await page.getByRole('button', { name: 'Annuler' }).boundingBox();
    const save = await page.getByRole('button', { name: 'Enregistrer' }).boundingBox();
    expect([cancel?.y, cancel?.height]).toEqual([save?.y, save?.height]);
    await shot(page, `post-edit-${theme}`);
  });

  test(`the switch of the link previews (${theme})`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1100 });
    await page.addInitScript((theme) => {
      localStorage.setItem('plimail.mock.theme', theme);
      localStorage.setItem('plimail.theme', theme);
    }, theme);
    await page.goto('/settings/admin/services');
    const toggle = page.getByRole('switch', { name: 'Aperçus des liens' });
    await toggle.scrollIntoViewIfNeeded();
    await expect(toggle).toBeChecked();
    await shot(page, `switch-${theme}`);
  });
}
