// Accessibility of every screen on main, against the MSW fixtures: axe in both themes with the menus and
// dialogs open, the keyboard-only journeys, what a screen reader hears (headings, live regions, the focus
// coming back when a dialog closes) and reduced motion.
import { createRequire } from 'node:module';
import { expect, type Page, test } from '@playwright/test';
import { CALENDAR_WEEK, screens } from './deadButtons.screens.ts';

const require = createRequire(import.meta.url);

type Violation = { id: string; impact: string | null; nodes: { target: string[] }[] };

/** axe on the whole page, the open menus and dialogs included; one line per rule and element. */
async function violations(page: Page): Promise<string[]> {
  await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
  const found = await page.evaluate(async () => {
    const axe = (window as unknown as { axe: { run: (c: object) => Promise<{ violations: unknown[] }> } })
      .axe;
    // emoji-mart is third-party shadow DOM whose aria we cannot change (aria-allowed-attr).
    return (await axe.run({ include: [document], exclude: [['em-emoji-picker']] })).violations as Violation[];
  });
  return found.flatMap((v) => v.nodes.map((n) => `${v.id} (${v.impact}) ${n.target.join(' ')}`));
}

async function settle(page: Page) {
  // The app itself: the mock server starts first, and the network is idle in between.
  await page
    .locator('h1')
    .first()
    .waitFor({ state: 'attached', timeout: 10_000 })
    .catch(() => {});
  await page.evaluate(() => document.fonts.ready);
  await page
    .locator('[role="status"][aria-label="Chargement…"]')
    .first()
    .waitFor({ state: 'detached', timeout: 5000 })
    .catch(() => {});
  // Lists loaded from the server (calendars, versions) are skeletons until they arrive: axe reads them settled.
  await page.waitForLoadState('networkidle');
  // Popovers and dialogs fade in; reduced motion makes it instant, the wait covers the last frame.
  await page.waitForTimeout(300);
}

/** One page state per screen of the dead-button audit: a sidebar part and its page are the same state. */
const states = new Map<string, Pick<(typeof screens)[number], 'name' | 'url' | 'prepare'>>();
for (const s of screens) {
  const key = `${s.url}|${s.prepare ? s.name : ''}`;
  if (!states.has(key)) states.set(key, s);
}
/** The dialogs and menus that the dead-button screens do not leave open. */
const press = (name: string) => async (p: Page) => {
  await p.getByRole('button', { name }).first().click();
  await p.locator('[role="dialog"], [role="menu"], [role="alertdialog"]').first().waitFor();
};
for (const o of [
  { name: 'Nouvel événement (formulaire)', url: '/calendar', prepare: press('Nouvel événement') },
  { name: 'Menu du profil', url: '/mail', prepare: press('Profil et réglages') },
  { name: 'Nouvelle liste de tâches', url: '/tasks', prepare: press('Nouvelle liste') },
  {
    name: 'Réparer la recherche (confirmation)',
    url: '/settings/advanced',
    prepare: press('Réparer la recherche'),
  },
]) {
  states.set(o.name, o);
}

test.describe.configure({ mode: 'parallel' });

for (const theme of ['dark', 'light'] as const) {
  for (const s of states.values()) {
    test(`axe, ${theme === 'dark' ? 'sombre' : 'clair'} : ${s.name}`, async ({ page }) => {
      await page.goto(s.url);
      await settle(page);
      if (s.prepare) await s.prepare(page);
      // The preference the fixtures serve is dark; once it has applied, the page is switched as Réglages does.
      if (theme === 'light') {
        await page.evaluate(() => {
          document.documentElement.dataset.theme = 'light';
        });
      }
      await settle(page);
      expect(await violations(page)).toEqual([]);
    });
  }
}

/** Presses Tab until `target` has the focus, as a keyboard user reaches it; fails past `max` presses. */
async function tabTo(page: Page, target: ReturnType<Page['locator']>, max = 250) {
  for (let i = 0; i < max; i++) {
    if (await target.evaluate((el) => el === document.activeElement).catch(() => false)) return;
    await page.keyboard.press('Tab');
  }
  throw new Error(`not reached by Tab in ${max} presses`);
}

/** Text that `action` put into a live region that was already in the page: what a screen reader reads out. */
async function announced(page: Page, action: () => Promise<void>): Promise<string> {
  await page.evaluate(() => {
    const w = window as unknown as { __heard: string[] };
    w.__heard = [];
    const regions = [
      ...document.querySelectorAll(
        '[aria-live]:not([aria-live="off"]), [role="status"], [role="alert"], [role="log"]',
      ),
    ];
    const observer = new MutationObserver(() => {
      for (const r of regions) {
        const text = r.textContent?.trim();
        if (text && !w.__heard.includes(text)) w.__heard.push(text);
      }
    });
    for (const r of regions) observer.observe(r, { childList: true, subtree: true, characterData: true });
  });
  await action();
  await page.waitForTimeout(500);
  return page.evaluate(() => (window as unknown as { __heard: string[] }).__heard.join(' | '));
}

test.describe('au clavier seul', () => {
  test('lire un mail', async ({ page }) => {
    await page.goto('/mail');
    await settle(page);
    const list = page.getByRole('region', { name: 'Liste des mails' });
    await tabTo(page, list.getByRole('link').first());
    await page.keyboard.press('Enter');
    const reading = page.getByRole('region', { name: 'Lecture' });
    await expect(reading.getByRole('heading', { level: 2 })).toBeVisible();
    // From the list, the reading pane's toolbar is the next stop.
    await tabTo(page, reading.getByRole('button', { name: 'Archiver' }));
  });

  test('créer un événement', async ({ page }) => {
    await page.goto('/calendar');
    await settle(page);
    await tabTo(page, page.getByRole('button', { name: 'Nouvel événement' }));
    await page.keyboard.press('Enter');
    const form = page.getByRole('dialog', { name: 'Nouvel événement' });
    await expect(form).toBeVisible();
    await expect(form.getByRole('textbox', { name: 'Titre' })).toBeFocused();
    await page.keyboard.type('Revue a11y');
    await tabTo(page, form.getByRole('button', { name: 'Créer' }));
    // The fixtures do not list what is created: the request is what shows the event was made.
    const created = page.waitForRequest(
      (r) =>
        r.method() === 'POST' &&
        r.url().endsWith('/api/calendar/events') &&
        !!r.postData()?.includes('Revue a11y'),
    );
    await page.keyboard.press('Enter');
    await created;
    await expect(form).toBeHidden();
  });

  test('créer une tâche', async ({ page }) => {
    await page.goto('/tasks');
    await settle(page);
    await tabTo(page, page.getByRole('button', { name: 'Nouvelle tâche' }));
    await page.keyboard.press('Enter');
    await expect(page.getByRole('textbox', { name: 'Ajouter une tâche' })).toBeFocused();
    // « aujourd'hui »: the task lands in the view on screen.
    await page.keyboard.type("Relire le rapport a11y aujourd'hui");
    await page.keyboard.press('Enter');
    await expect(page.getByText('Relire le rapport a11y')).toBeVisible();
  });

  test('ouvrir les réglages et changer le thème', async ({ page }) => {
    await page.goto('/mail');
    await settle(page);
    await tabTo(page, page.getByRole('button', { name: /Profil et réglages/ }));
    await page.keyboard.press('Enter');
    // The arrows walk the entries of the menu to Réglages.
    const entry = page.getByRole('menuitem', { name: 'Réglages' });
    await expect(entry).toBeVisible();
    for (let i = 0; i < 8 && !(await entry.evaluate((el) => el === document.activeElement)); i++)
      await page.keyboard.press('ArrowDown');
    await expect(entry).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/settings\/general$/);
    await tabTo(page, page.getByRole('radio', { name: 'Sombre' }));
    await page.keyboard.press('ArrowRight');
    await expect(page.getByRole('radio', { name: 'Clair' })).toBeChecked();
  });
});

test.describe('lecteur d’écran', () => {
  test('chaque écran a un seul titre de niveau 1 et ne saute pas de niveau', async ({ page }) => {
    // About thirty screens in a row, each settled.
    test.setTimeout(180_000);
    const bad: string[] = [];
    for (const url of [...new Set(screens.map((s) => s.url))]) {
      await page.goto(url);
      await settle(page);
      // The title of a lazy screen arrives with its chunk.
      await page
        .locator('h1:visible')
        .first()
        .waitFor({ timeout: 5000 })
        .catch(() => {});
      const levels = await page.evaluate(() =>
        [...document.querySelectorAll('h1, h2, h3, h4, h5, h6, [role="heading"]')]
          .filter((h) => !h.closest('[aria-hidden="true"], [hidden]'))
          .map((h) => Number(h.getAttribute('aria-level') ?? h.tagName.slice(1))),
      );
      if (levels.filter((l) => l === 1).length !== 1)
        bad.push(`${url}: ${levels.filter((l) => l === 1).length} h1`);
      levels.forEach((l, i) => {
        const before = levels[i - 1];
        if (before !== undefined && l > before + 1) bad.push(`${url}: h${before} puis h${l}`);
      });
    }
    expect(bad).toEqual([]);
  });

  test('le focus revient à l’élément d’origine quand un dialogue ou un menu se ferme', async ({ page }) => {
    test.setTimeout(120_000);
    const cases: { url: string; trigger: (p: Page) => ReturnType<Page['locator']>; open?: string }[] = [
      {
        url: '/mail?m=00000000-0000-4000-8000-000000007001',
        trigger: (p) => p.getByRole('button', { name: "Plus d'actions" }),
      },
      {
        url: '/mail?m=00000000-0000-4000-8000-000000007001',
        trigger: (p) => p.getByRole('button', { name: 'Assistant IA' }),
      },
      {
        url: '/mail?m=00000000-0000-4000-8000-000000007001',
        trigger: (p) => p.getByRole('button', { name: 'Réagir avec un emoji' }),
      },
      { url: '/calendar', trigger: (p) => p.getByRole('button', { name: 'Nouvel événement' }) },
      {
        url: CALENDAR_WEEK,
        trigger: (p) => p.locator('main section[tabindex="0"]').getByRole('button').first(),
      },
      {
        url: '/settings/advanced',
        trigger: (p) => p.getByRole('button', { name: 'Réparer la recherche' }).first(),
      },
      { url: '/tasks', trigger: (p) => p.getByRole('button', { name: 'Nouvelle liste' }) },
      { url: '/mail', trigger: (p) => p.getByRole('button', { name: /Profil et réglages/ }) },
    ];
    const bad: string[] = [];
    for (const c of cases) {
      await page.goto(c.url);
      await settle(page);
      const trigger = c.trigger(page);
      const name = (await trigger.getAttribute('aria-label')) ?? (await trigger.textContent()) ?? '';
      await tabTo(page, trigger);
      await page.keyboard.press('Enter');
      // The focus goes into what opened, at once: an Échap pressed right away must reach it. "At once" is counted
      // from the moment it is on the page (a slow runner takes its time to draw it, which is not what is checked).
      await page
        .locator('[role="dialog"], [role="menu"], [role="alertdialog"]')
        .first()
        .waitFor({ timeout: 5_000 })
        .catch(() => {});
      const inside = await page
        .waitForFunction(
          () => document.activeElement?.closest('[role="dialog"], [role="menu"], [role="alertdialog"]'),
          null,
          {
            timeout: 300,
          },
        )
        .then(() => true)
        .catch(() => false);
      if (!inside) bad.push(`${c.url} « ${name.trim()} » : focus pas dans le dialogue`);
      await page.keyboard.press('Escape');
      await page.waitForTimeout(300);
      if (!(await trigger.evaluate((el) => el === document.activeElement)))
        bad.push(`${c.url} « ${name.trim()} »`);
    }
    // The palette and the shortcut help open from anywhere: the focus goes back where it was.
    await page.goto('/mail');
    await settle(page);
    // Reached with Tab, as a keyboard user does (a programmatic focus would not count as keyboard use).
    const first = page.getByRole('region', { name: 'Liste des mails' }).getByRole('link').first();
    await tabTo(page, first);
    for (const key of ['Control+k', '?']) {
      await page.keyboard.press(key);
      await expect(page.getByRole('dialog')).toBeVisible();
      await page.waitForFunction(() => document.activeElement?.closest('[role="dialog"]'), null, {
        timeout: 1000,
      });
      await page.keyboard.press('Escape');
      await page.waitForTimeout(300);
      if (!(await first.evaluate((el) => el === document.activeElement))) bad.push(`/mail ${key}`);
    }
    expect(bad).toEqual([]);
  });

  test('le résultat d’une action est lu : tâche terminée, synchronisation lancée', async ({ page }) => {
    await page.goto('/tasks');
    await settle(page);
    await expect(page.getByText('Payer la facture Swisscom')).toBeVisible();
    await page.waitForLoadState('networkidle');
    const done = await announced(page, () =>
      page
        .getByRole('button', { name: /^Terminer : / })
        .first()
        .click(),
    );
    expect(done).not.toBe('');
    await page.goto('/settings/advanced');
    await settle(page);
    const started = await announced(page, () => page.getByRole('button', { name: 'Synchroniser' }).click());
    expect(started).toContain('Lancée');
  });
});

test('mouvement réduit : aucune animation ni transition ne dure', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/mail');
  await settle(page);
  // The page's own rule applies (every element's transitions cut to 0.01 ms), not just an absence of motion.
  expect(
    await page.evaluate(() => Number.parseFloat(getComputedStyle(document.body).transitionDuration)),
  ).toBe(0.00001);
  await page.keyboard.press('Control+k');
  await page.getByRole('dialog').waitFor();
  const long = await page.evaluate(
    () =>
      [...document.querySelectorAll('*')].filter((el) => {
        const st = getComputedStyle(el);
        const ms = (v: string) =>
          Math.max(...v.split(',').map((x) => Number.parseFloat(x) * (x.trim().endsWith('ms') ? 1 : 1000)));
        return (
          ms(st.transitionDuration) > 20 || (st.animationName !== 'none' && ms(st.animationDuration) > 20)
        );
      }).length,
  );
  expect(long).toBe(0);
});
