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
  // Signed out, the page follows the computer; the lock screen has the theme chosen in the app.
  await page.emulateMedia({ colorScheme: theme });
  await page.addInitScript(
    ([t, s]) => {
      if (s) localStorage.setItem('plimail.mock.session', s);
      localStorage.setItem('plimail.theme', t as string);
    },
    [theme, session ?? ''],
  );
}

/** `polls`: the screen keeps a long poll open on purpose (the phone sign-in), so the network is never idle. */
async function settle(page: Page, polls = false) {
  await page.evaluate(() => document.fonts.ready);
  if (!polls) await page.waitForLoadState('networkidle');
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
const screens: {
  name: string;
  session?: 'signedOut' | 'locked';
  polls?: boolean;
  open: (page: Page) => Promise<void>;
}[] = [
  {
    name: 'login',
    open: async (page) => {
      await page.goto('/login');
      await expect(page.getByRole('button', { name: "Clé d'accès" })).toBeVisible();
    },
  },
  {
    name: 'login-error',
    open: async (page) => {
      await page.goto('/login');
      await page.getByLabel("Nom d'utilisateur").fill('noe');
      await page.getByLabel('Mot de passe', { exact: true }).fill('wrong');
      await page.getByRole('button', { name: 'Se connecter', exact: true }).click();
      await expect(page.getByRole('alert')).toHaveText("Nom d'utilisateur ou mot de passe incorrect.");
    },
  },
  {
    name: 'login-too-many',
    open: async (page) => {
      await page.goto('/login');
      await page.getByLabel("Nom d'utilisateur").fill('lent');
      await page.getByLabel('Mot de passe', { exact: true }).fill('whatever');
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
      await page.getByLabel('Mot de passe', { exact: true }).fill('whatever');
      await page.getByRole('button', { name: 'Se connecter', exact: true }).click();
      await expect(h1(page, 'Vérification en deux étapes')).toBeVisible();
    },
  },
  {
    name: 'totp-error',
    open: async (page) => {
      await page.goto('/login');
      await page.getByLabel("Nom d'utilisateur").fill('totp');
      await page.getByLabel('Mot de passe', { exact: true }).fill('whatever');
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
      await page.getByLabel('Mot de passe', { exact: true }).fill('whatever');
      await page.getByRole('button', { name: 'Se connecter', exact: true }).click();
      await expect(page.getByRole('img', { name: /Code QR/ })).toBeVisible();
    },
  },
  {
    name: 'recovery-codes',
    open: async (page) => {
      await page.goto('/login');
      await page.getByLabel("Nom d'utilisateur").fill('enroll');
      await page.getByLabel('Mot de passe', { exact: true }).fill('whatever');
      await page.getByRole('button', { name: 'Se connecter', exact: true }).click();
      await page.getByLabel('Code', { exact: true }).fill('123456');
      await page.getByRole('button', { name: 'Activer et se connecter' }).click();
      await expect(h1(page, 'Vos codes de secours')).toBeVisible();
    },
  },
  {
    name: 'phone',
    polls: true,
    open: async (page) => {
      // The demo's phone would scan and approve by itself.
      await page.addInitScript(() => localStorage.setItem('plimail.mock.qr', 'manual'));
      await page.goto('/login');
      await page.getByRole('button', { name: 'Connexion par téléphone' }).click();
      await expect(page.getByRole('img', { name: 'Code QR de connexion' })).toBeVisible();
    },
  },
  {
    name: 'new-pin',
    open: async (page) => {
      await page.goto('/login?notice=pinForgotten');
      await page.getByLabel("Nom d'utilisateur").fill('noe');
      await page.getByLabel('Mot de passe', { exact: true }).fill('whatever');
      await page.getByRole('button', { name: 'Se connecter', exact: true }).click();
      await expect(h1(page, 'Nouveau code PIN')).toBeVisible();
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
    name: 'forgot-sent',
    open: async (page) => {
      await page.goto('/forgot');
      await page.getByLabel('Adresse de récupération').fill('noe@example.com');
      await page.getByRole('button', { name: 'Envoyer le lien' }).click();
      await expect(page.getByRole('status')).toBeVisible();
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
      await settle(page, screen.polls);
      await page.screenshot({ path: join(outDir, `${theme}-${screen.name}.png`) });
      expect(await violations(page)).toEqual([]);
    });
  }
}

test('sign-in with the authenticator code opens the page the user came from', async ({ page }) => {
  await prepare(page, 'dark', 'signedOut');
  await page.goto('/calendar');
  await expect(h1(page, 'Connexion')).toBeVisible();
  await page.getByLabel("Nom d'utilisateur").fill('totp');
  await page.getByLabel('Mot de passe', { exact: true }).fill('whatever');
  await page.getByRole('button', { name: 'Se connecter', exact: true }).click();
  await page.getByLabel('Code').fill('123456');
  await page.getByRole('button', { name: 'Vérifier' }).click();
  await expect(page).toHaveURL(/\/calendar$/);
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

test('signed out, the page follows the computer; signed in, the chosen theme is back', async ({ page }) => {
  // Chosen here before: light. The computer: dark. (The mock server's own preference is dark.)
  await prepare(page, 'dark', 'signedOut');
  await page.addInitScript(() => localStorage.setItem('plimail.theme', 'light'));
  const canvas = () => page.evaluate(() => getComputedStyle(document.documentElement).colorScheme);
  await page.goto('/login');
  await expect(h1(page, 'Connexion')).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'system');
  expect(await canvas()).toBe('dark');
  await page.emulateMedia({ colorScheme: 'light' });
  expect(await canvas()).toBe('light');
  await page.getByLabel("Nom d'utilisateur").fill('noe');
  await page.getByLabel('Mot de passe', { exact: true }).fill('whatever');
  await page.getByRole('button', { name: 'Se connecter', exact: true }).click();
  await expect(page.getByRole('navigation', { name: 'Boîtes aux lettres' })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
});

for (const width of [320, 390, 760]) {
  test(`${width} px: nothing of the signed-out pages is cut`, async ({ browser }) => {
    test.setTimeout(600_000);
    mkdirSync(outDir, { recursive: true });
    for (const theme of ['dark', 'light'] as const) {
      for (const screen of screens.filter((x) => !x.session)) {
        // A page each: the phone sign-in leaves a long poll open, which would hold back the mock server's next answers.
        const page = await browser.newPage({ viewport: { width, height: 900 } });
        await prepare(page, theme);
        await screen.open(page);
        await settle(page, screen.polls);
        const over = await page.evaluate(() => {
          const wide = [...document.querySelectorAll('header, main, main *, footer')].filter((el) => {
            const box = el.getBoundingClientRect();
            return box.width > 1 && (box.right > innerWidth + 0.5 || box.left < -0.5);
          });
          return wide.map((el) => el.outerHTML.slice(0, 120));
        });
        expect(over, screen.name).toEqual([]);
        await page.screenshot({ path: join(outDir, `${theme}-${screen.name}-${width}.png`) });
        await page.close();
      }
    }
  });
}
