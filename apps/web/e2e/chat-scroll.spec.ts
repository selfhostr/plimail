import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';

const out = process.env.SHOTS_DIR ?? join(import.meta.dirname, '..', 'test-results', 'zz');
mkdirSync(out, { recursive: true });

async function boot(page: Page, light: boolean) {
  await page.clock.setFixedTime(new Date('2026-12-17T10:00:00+01:00'));
  await page.addInitScript((l) => {
    if (l) {
      localStorage.setItem('plimail.mock.theme', 'light');
      localStorage.setItem('plimail.theme', 'light');
    }
  }, light);
  await page.goto('/chat');
  await expect(page.getByRole('searchbox', { name: 'Rechercher', exact: true })).toBeVisible();
}

const post = (page: Page, id: string, body: object) =>
  page.evaluate(
    async ([i, b]) => {
      await fetch(`/api/chat/conversations/${i}/messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(b),
      });
    },
    [id, body] as const,
  );

for (const theme of ['dark', 'light'] as const) {
  test(`chat scroll: order, arrow and return, ${theme}`, async ({ page }) => {
    test.setTimeout(120_000);
    await boot(page, theme === 'light');
    await page.getByRole('button', { name: 'Nouveau' }).click();
    await page.getByRole('menuitem', { name: 'Nouvelle équipe' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Nom de l’équipe').fill('chantiers');
    await dialog.getByRole('checkbox', { name: 'Salon de posts' }).check();
    await dialog.getByRole('button', { name: 'Créer' }).click();
    await expect(dialog).toBeHidden();
    const id = await page.evaluate(async () => {
      const l = await fetch('/api/chat/conversations').then((r) => r.json());
      return (l.conversations as { id: string; name: string }[]).find((c) => c.name === 'chantiers')
        ?.id as string;
    });
    for (let i = 1; i <= 30; i++) {
      await page.clock.setFixedTime(new Date(Date.parse('2026-12-17T08:00:00+01:00') + i * 60_000));
      await post(page, id, {
        title: `Chantier ${i}`,
        text: `Détail du chantier numéro ${i}, ligne un.\nLigne deux du chantier ${i}.`,
      });
    }
    await page.clock.setFixedTime(new Date('2026-12-17T10:00:00+01:00'));
    const goto = async (name: string) => {
      await page.getByText(name, { exact: true }).first().click();
    };
    await goto('général');
    await goto('chantiers');
    const list = page.getByRole('list', { name: 'Posts' });
    await expect(list.getByRole('button', { name: /^Chantier 30/ })).toBeVisible();
    await page.waitForTimeout(500);
    await page.screenshot({ path: join(out, `first-${theme}.png`) });
    await expect(list.getByRole('button', { name: /^Chantier 30/ })).toBeInViewport();
    // newest at the bottom
    const order = await list
      .getByRole('button', { name: /^Chantier \d+/ })
      .evaluateAll((els) => els.map((e) => (e.getAttribute('aria-label') ?? '').split(',')[0]));
    expect(order[0]).toBe('Chantier 1');
    expect(order.at(-1)).toBe('Chantier 30');
    await page.mouse.move(0, 899);
    await page.screenshot({ path: join(out, `posts-bottom-${theme}.png`) });
    const arrow = page.getByRole('button', { name: 'Revenir au dernier post' });
    await expect(arrow).toHaveCount(0);
    // go up
    await list.getByRole('button', { name: /^Chantier 12/ }).scrollIntoViewIfNeeded();
    await page.mouse.move(700, 400);
    await page.mouse.wheel(0, -300);
    await expect(arrow).toBeVisible();
    await page.mouse.move(0, 899);
    await page.screenshot({ path: join(out, `posts-up-${theme}.png`) });
    // an open post closes: same post at the same place, the arrow there before any scroll
    const row = list.getByRole('button', { name: /^Chantier 12/ });
    const before = await row.boundingBox();
    await row.click();
    await page.getByRole('button', { name: 'Posts', exact: true }).click();
    await expect(row).toBeInViewport();
    const after = await row.boundingBox();
    expect(Math.abs((after?.y ?? 0) - (before?.y ?? 0))).toBeLessThan(40);
    await expect(arrow).toBeVisible();
    // left higher up, someone posts, and back: the newest post, whole
    await goto('général');
    await page.evaluate((i) => {
      const w = window as unknown as { __mockChat: { incoming(id: string, text: string): void } };
      w.__mockChat.incoming(i, 'Annonce de Théo');
    }, id);
    await goto('chantiers');
    await expect(list.getByRole('button', { name: /^Annonce de Théo/ })).toBeInViewport({ ratio: 1 });
    await expect(arrow).toHaveCount(0);
    await list.getByRole('button', { name: /^Chantier 12/ }).scrollIntoViewIfNeeded();
    await page.mouse.move(700, 400);
    await page.mouse.wheel(0, -300);
    await expect(arrow).toBeVisible();
    // the arrow returns to the newest
    await arrow.click();
    await expect(list.getByRole('button', { name: /^Annonce de Théo/ })).toBeInViewport();
    await expect(arrow).toHaveCount(0, { timeout: 5000 });
  });
}

type Slow = { __slow: number };
for (const [width, height] of [
  [1440, 900],
  [390, 844],
] as const) {
  test(`chat scroll: a posts channel opens on its newest post, ${width} wide`, async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width, height });
    // The posts and the messages can be made slow to come, as on a real network.
    await page.addInitScript(() => {
      const w = window as unknown as Slow;
      w.__slow = 0;
      const real = window.fetch.bind(window);
      window.fetch = async (input, init) => {
        const url = input instanceof Request ? input.url : String(input);
        if (w.__slow && /\/(posts|messages)/.test(url)) await new Promise((r) => setTimeout(r, w.__slow));
        return real(input, init);
      };
    });
    await page.goto('/chat');
    await expect(page.locator('a[href^="/chat?c="]').first()).toBeAttached();
    const make = (name: string, posts: number) =>
      page.evaluate(
        async ([name, posts]) => {
          const send = (path: string, body: object) =>
            fetch(path, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify(body),
            }).then((r) => r.json());
          const { team } = await send('/api/chat/teams', { name, memberIds: [], posts: true });
          for (let i = 1; i <= posts; i++) {
            await send(`/api/chat/conversations/${team.id}/messages`, {
              title: `${name} ${i}`,
              text: `Texte ${i}`,
            });
            // Two posts of the same millisecond have no order.
            await new Promise((r) => setTimeout(r, 2));
          }
          return team.id as string;
        },
        [name, posts] as const,
      );
    // Two pages for the first; the column is a drawer on a phone, its links are there all the same.
    const alpha = await make('alpha', 40);
    const beta = await make('beta', 25);
    const enter = (id: string) =>
      page.locator(`a[href="/chat?c=${id}"]`).evaluate((a) => (a as HTMLElement).click());
    const list = page.getByRole('list', { name: 'Posts' });
    const shows = (name: string) =>
      expect(list.getByRole('button', { name: new RegExp(`^${name},`) })).toBeInViewport({ ratio: 1 });
    await page.evaluate(() => {
      (window as unknown as Slow).__slow = 700;
    });
    await expect(page.locator(`a[href="/chat?c=${beta}"]`)).toHaveCount(1);
    await enter(alpha);
    await shows('alpha 40');
    await enter(beta);
    await shows('beta 25');
    const top = () =>
      list.evaluate((ul) => {
        const view = ul.closest('[class*="postsScroll"]') as HTMLElement;
        view.scrollTop = 0;
      });
    // Left at its very top, then entered from another posts channel: from the cache, then with what came since.
    await top();
    await enter(alpha);
    await shows('alpha 40');
    await page.evaluate((i) => {
      const w = window as unknown as { __mockChat: { incoming(id: string, text: string): void } };
      w.__mockChat.incoming(i, 'Annonce de Théo');
    }, beta);
    await enter(beta);
    await shows('Annonce de Théo');
    // Its own row, while it is read higher up.
    await top();
    await enter(beta);
    await shows('Annonce de Théo');
  });
}
