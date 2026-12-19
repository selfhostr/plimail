// The sign-in, recovery and lock screens against the mock API (src/mocks/authHandlers.ts): a capture of each
// at 1440×900 in both themes for the PR (there is no mockup of them), and axe on each.
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';

const require = createRequire(import.meta.url);
const outDir = join(import.meta.dirname, '..', 'test-results', 'auth');

type Theme = 'dark' | 'light';

async function prepare(page: Page, theme: Theme, session?: 'signedOut' | 'locked') {
  await page.addInitScript(
    ([t, s]) => {
      if (s) localStorage.setItem('plimail.mock.session', s);
      // The cached theme preference, applied before the first paint like the app's own start script.
      localStorage.setItem('plimail.theme', t as string);
      if (document.documentElement) document.documentElement.dataset.theme = t as string;
    },
    [theme, session ?? ''],
  );
}

async function settle(page: Page) {
  await page.evaluate(() => document.fonts.ready);
  await page.waitForLoadState('networkidle');
}

async function violations(page: Page) {
  await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
  return page.evaluate(async () => {
    const axe = (window as unknown as { axe: { run: (c: Document) => Promise<{ violations: unknown[] }> } })
      .axe;
    return (await axe.run(document)).violations;
  });
}

const h1 = (page: Page, name: string) => page.getByRole('heading', { level: 1, name });

/** Each screen: how to reach it, and the heading that says it is there. */
const screens: { name: string; session?: 'signedOut' | 'locked'; open: (page: Page) => Promise<void> }[] = [
  {
    name: 'login',
    open: async (page) => {
      await page.goto('/login');
      await expect(page.getByRole('button', { name: "Se connecter avec une clé d'accès" })).toBeVisible();
    },
  },
  {
    name: 'login-error',
    open: async (page) => {
      await page.goto('/login');
      await page.getByLabel("Nom d'utilisateur").fill('noe');
      await page.getByLabel('Mot de passe').fill('wrong');
      await page.getByRole('button', { name: 'Se connecter', exact: true }).click();
      await expect(page.getByRole('alert')).toHaveText("Nom d'utilisateur ou mot de passe incorrect.");
    },
  },
  {
    name: 'login-too-many',
    open: async (page) => {
      await page.goto('/login');
      await page.getByLabel("Nom d'utilisateur").fill('lent');
      await page.getByLabel('Mot de passe').fill('whatever');
      await page.getByRole('button', { name: 'Se connecter', exact: true }).click();
      await expect(page.getByRole('alert')).toContainText("Trop d'essais");
    },
  },
  {
    name: 'session-expired',
    open: async (page) => {
      await page.goto('/login?redirect=%2Fcalendar&notice=expired');
      await expect(page.getByRole('status')).toContainText('Votre session a expiré');
    },
  },
  {
    name: 'totp',
    open: async (page) => {
      await page.goto('/login');
      await page.getByLabel("Nom d'utilisateur").fill('totp');
      await page.getByLabel('Mot de passe').fill('whatever');
      await page.getByRole('button', { name: 'Se connecter', exact: true }).click();
      await expect(h1(page, 'Vérification en deux étapes')).toBeVisible();
    },
  },
  {
    name: 'totp-error',
    open: async (page) => {
      await page.goto('/login');
      await page.getByLabel("Nom d'utilisateur").fill('totp');
      await page.getByLabel('Mot de passe').fill('whatever');
      await page.getByRole('button', { name: 'Se connecter', exact: true }).click();
      await page.getByLabel('Code').fill('000000');
      await page.getByRole('button', { name: 'Vérifier' }).click();
      await expect(page.getByRole('alert')).toContainText('Code incorrect');
    },
  },
  {
    name: 'enroll',
    open: async (page) => {
      await page.goto('/login');
      await page.getByLabel("Nom d'utilisateur").fill('enroll');
      await page.getByLabel('Mot de passe').fill('whatever');
      await page.getByRole('button', { name: 'Se connecter', exact: true }).click();
      await expect(page.getByRole('img', { name: /Code QR/ })).toBeVisible();
    },
  },
  {
    name: 'register',
    open: async (page) => {
      await page.goto('/register?invite=invitation');
      await expect(page.getByText('Invitation pour marc@example.com.')).toBeVisible();
      expect(page.url()).not.toContain('invitation');
    },
  },
  {
    name: 'forgot',
    open: async (page) => {
      await page.goto('/forgot');
      await expect(h1(page, 'Mot de passe oublié')).toBeVisible();
    },
  },
  {
    name: 'reset',
    open: async (page) => {
      await page.goto('/?reset_token=mock-token');
      await expect(h1(page, 'Nouveau mot de passe')).toBeVisible();
      expect(page.url()).not.toContain('mock-token');
    },
  },
  {
    name: 'locked',
    session: 'locked',
    open: async (page) => {
      await page.goto('/mail');
      // b13bfede2: the lock screen shows only its title and the PIN boxes, no longer the account name.
      await expect(h1(page, 'Session verrouillée')).toBeVisible();
      await expect(page.getByText('Noé')).toHaveCount(0);
    },
  },
];

for (const theme of ['dark', 'light'] as const) {
  for (const screen of screens) {
    test(`${theme} ${screen.name}: capture, axe`, async ({ page }) => {
      mkdirSync(outDir, { recursive: true });
      await prepare(page, theme, screen.session);
      await screen.open(page);
      await settle(page);
      await page.screenshot({ path: join(outDir, `${theme}-${screen.name}.png`) });
      expect(await violations(page)).toEqual([]);
    });
  }
}

test('sign-in with the authenticator code opens the page the user came from', async ({ page }) => {
  await prepare(page, 'dark', 'signedOut');
  await page.goto('/tasks');
  await expect(h1(page, 'Connexion')).toBeVisible();
  await page.getByLabel("Nom d'utilisateur").fill('totp');
  await page.getByLabel('Mot de passe').fill('whatever');
  await page.getByRole('button', { name: 'Se connecter', exact: true }).click();
  await page.getByLabel('Code').fill('123456');
  await page.getByRole('button', { name: 'Vérifier' }).click();
  await expect(page).toHaveURL(/\/tasks$/);
});

test('the lock screen gives the app back with the PIN', async ({ page }) => {
  await prepare(page, 'dark', 'locked');
  await page.goto('/mail');
  // A wrong code of six digits is refused by itself, with the tries left; a short right one needs Enter.
  await page.getByLabel('Code PIN').fill('000000');
  await expect(page.getByRole('alert')).toHaveText(/Encore 4 essais/);
  await page.getByLabel('Code PIN').fill('1234');
  await page.getByLabel('Code PIN').press('Enter');
  await expect(page.getByRole('navigation', { name: 'Boîtes aux lettres' })).toBeVisible();
});
