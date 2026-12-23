// A read-only walk through a running demo (real API, real mail engine), run by hand or by
// `scripts/demo-smoke.sh` with DEMO_URL; it is not part of CI (playwright.config.ts ignores it).
//
// It signs in on /demo-login.html, opens each screen and looks at what the user sees. Everything it finds wrong
// is collected, with the step it happened in, and reported together at the end on one `DEMO-SMOKE` line:
// a console error, a page error, an unexpected 4xx / 5xx, a request that is not a GET (it is answered by
// the test itself, so the demo is never written to), a screen that does not show what it should.
import { expect, test } from '@playwright/test';

const USER = process.env.DEMO_USER ?? 'demo';
const PASSWORD = process.env.DEMO_PASSWORD ?? 'plimail-demo';

/**
 * Answers that are known and asked of the API on issue #49: listed so that the line stays OK until a new problem
 * appears. Take an entry out when the route exists.
 */
const EXPECTED: RegExp[] = [
  /^404 \/api\/calendar\/(shared-with-me|share-targets)$/, // calendar sharing routes, DEMANDE of 2026-12-03
];

type Problem = { step: string; what: string };

test('the demo, read only', async ({ page }) => {
  const problems: Problem[] = [];
  const steps: string[] = [];
  let step = 'start';
  const note = (what: string) => problems.push({ step, what });

  page.on('console', (m) => {
    // The browser logs every refused request as "Failed to load resource": the response handler below already
    // reports those (with the URL), or lets a known one through.
    if (m.type() === 'error' && !m.text().startsWith('Failed to load resource'))
      note(`console: ${m.text().slice(0, 200)}`);
  });
  page.on('pageerror', (e) => note(`page error: ${e.message.slice(0, 200)}`));
  page.on('response', (r) => {
    const url = new URL(r.url());
    if (r.status() >= 400 && !EXPECTED.some((re) => re.test(`${r.status()} ${url.pathname}`))) {
      note(`${r.status()} ${r.request().method()} ${url.pathname}`);
    }
  });
  // Reading only: any write the app tries is flagged and answered with an empty success, so that nothing
  // changes on the demo and the app does not stumble on a refusal of its own.
  await page.route('**/api/**', async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (req.method() === 'GET' || req.method() === 'HEAD' || path === '/api/auth/login')
      return route.continue();
    note(`write attempted: ${req.method()} ${path}`);
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' });
  });

  async function run(name: string, body: () => Promise<void>) {
    step = name;
    const before = problems.length;
    try {
      await body();
    } catch (e) {
      note(`did not show: ${(e as Error).message.split('\n')[0]?.slice(0, 200)}`);
    }
    steps.push(`${name}${problems.length > before ? ' ✗' : ' ✓'}`);
  }

  const goto = async (path: string) => {
    await page.goto(path);
    await page.waitForLoadState('networkidle');
  };

  await run('login', async () => {
    await page.goto('/demo-login.html');
    await page.getByLabel('Utilisateur').fill(USER);
    await page.getByLabel('Mot de passe', { exact: true }).fill(PASSWORD);
    await page.getByRole('button', { name: 'Se connecter' }).click();
    await page.waitForURL('**/mail**');
    await expect(page.getByRole('region', { name: 'Liste des mails' })).toBeVisible();
  });

  await run('mail list', async () => {
    const list = page.getByRole('region', { name: 'Liste des mails' });
    await expect(list.getByRole('link').first()).toBeVisible();
  });

  await run('mail open', async () => {
    // A message already read: opening an unread one asks the server to mark it read, which is a write.
    const read = page
      .getByRole('region', { name: 'Liste des mails' })
      .locator('a[data-msg-link]:not([aria-label*="non lu"])');
    const link = (await read.count()) > 0 ? read.first() : page.locator('a[data-msg-link]').first();
    await link.click();
    const frame = page.locator('iframe[title="Contenu du mail"]');
    await expect(frame).toBeVisible();
    await expect(page.frameLocator('iframe[title="Contenu du mail"]').locator('body')).not.toBeEmpty();
  });

  await run('mail folder', async () => {
    const nav = page.getByRole('navigation', { name: 'Boîtes aux lettres' });
    const sent = nav.getByRole('link', { name: /^Envoyés|^Sent/ }).first();
    await expect(sent).toBeVisible();
    await sent.click();
    await expect(page).toHaveURL(/\/mail\/[^/]+\/.+/);
    await expect(page.getByRole('region', { name: 'Liste des mails' })).toBeVisible();
    await page.waitForLoadState('networkidle');
  });

  await run('calendar week', async () => {
    await goto('/calendar');
    await expect(page.getByRole('region', { name: 'Semaine' })).toBeVisible();
  });

  await run('calendar month', async () => {
    await page.getByRole('button', { name: 'Mois', exact: true }).click();
    await expect(
      page
        .getByRole('grid')
        .or(page.getByRole('region', { name: 'Mois' }))
        .first(),
    ).toBeVisible();
    await page.waitForLoadState('networkidle');
  });

  await run('contacts', async () => {
    await goto('/contacts');
    await expect(page.getByPlaceholder('Rechercher un contact')).toBeVisible();
  });

  await run('tasks', async () => {
    await goto('/tasks');
    await expect(page.locator('#task-quick-add')).toBeVisible();
  });

  await run('settings', async () => {
    await goto('/settings/general');
    await expect(page.getByRole('navigation', { name: 'Sections des réglages' })).toBeVisible();
  });

  await run('palette', async () => {
    await goto('/mail');
    await page.keyboard.press('Control+k');
    const palette = page.getByRole('dialog', { name: 'Palette de commandes' });
    await expect(palette).toBeVisible();
    await palette.getByRole('searchbox').fill('param');
    await expect(palette.getByRole('menuitem').first()).toBeVisible();
    await page.keyboard.press('Escape');
  });

  const summary = `DEMO-SMOKE ${problems.length === 0 ? 'OK' : 'FAIL'} ${steps.join(' ')}${
    problems.length
      ? ` | ${problems.length} problem(s): ${problems.map((p) => `[${p.step}] ${p.what}`).join(' ; ')}`
      : ''
  }`;
  console.log(summary);
  expect(problems, summary).toEqual([]);
});
