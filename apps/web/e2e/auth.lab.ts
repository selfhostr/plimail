// Sign-in against the real backend: apps/api serving this app's build, on an empty database of the lab
// (run by hand on the build VM, see playwright.lab.config.ts). Creates the e2e test account of e2e/har
// (first user, with a TOTP secret), then: wrong password, password + TOTP, back to the page asked for;
// a session ended on the server while the app is open; a session locked on the server; axe on the way.
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { type APIRequestContext, expect, type Page, test } from '@playwright/test';

const require = createRequire(import.meta.url);
const username = process.env.E2E_USERNAME ?? 'e2e';
const password = process.env.E2E_PASSWORD ?? 'Passw0rd-e2e-test';
const PIN = '4826';
const H = { 'X-Requested-With': 'Plimail' };

/** RFC 6238 code (SHA-1, 30 s, 6 digits) of a base32 secret, for the step that contains `at`. */
function totp(secret: string, at = Date.now()): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const ch of secret.replace(/=+$/, '').toUpperCase()) {
    bits += alphabet.indexOf(ch).toString(2).padStart(5, '0');
  }
  const key = Buffer.from(bits.match(/.{8}/g)?.map((b) => Number.parseInt(b, 2)) ?? []);
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 30_000)));
  const mac = createHmac('sha1', key).update(counter).digest();
  const offset = (mac.at(-1) ?? 0) & 0xf;
  return String((mac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

/** A code the server has not seen yet: it refuses one it accepted in the last 90 s. */
async function freshCode(secret: string, used: Set<string>): Promise<string> {
  for (;;) {
    const code = totp(secret);
    if (!used.has(code)) {
      used.add(code);
      return code;
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
}

async function call(request: APIRequestContext, method: 'GET' | 'POST', path: string, data?: object) {
  const res = await request.fetch(path, { method, headers: H, ...(data ? { data } : {}) });
  expect(res.status(), `${method} ${path}`).toBe(200);
  return res.json();
}

let secret = '';
const used = new Set<string>();

test.beforeAll(async ({ playwright, baseURL }) => {
  // The test account: the first user of an empty database, then its authenticator.
  const request = await playwright.request.newContext({ baseURL });
  await call(request, 'POST', '/api/auth/register', {
    username,
    password,
    // The API is started with SETUP_CODE (e2e/README.md).
    setupCode: process.env.SETUP_CODE ?? 'lab-setup-code',
  });
  ({ secret } = await call(request, 'GET', '/api/totp/setup'));
  await call(request, 'POST', '/api/totp/enable', { code: await freshCode(secret, used), password });
  await call(request, 'POST', '/api/auth/logout', {});
  await request.dispose();
});

const axeSource = readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');

async function axe(page: Page) {
  // Evaluated through the protocol: the app's CSP (script-src 'self') stays on and refuses a script tag.
  await page.evaluate(axeSource);
  const found = await page.evaluate(async () => {
    const run = (window as unknown as { axe: { run: (c: Document) => Promise<{ violations: unknown[] }> } })
      .axe.run;
    return (await run(document)).violations;
  });
  expect(found).toEqual([]);
}

async function signIn(page: Page) {
  await page.getByLabel("Nom d'utilisateur").fill(username);
  await page.getByLabel('Mot de passe', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Se connecter', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Vérification en deux étapes' })).toBeVisible();
  await page.getByLabel('Code').fill(await freshCode(secret, used));
  await page.getByRole('button', { name: 'Vérifier' }).click();
}

test('password, TOTP, an expired session and a locked one, against apps/api', async ({ page }) => {
  test.setTimeout(240_000);
  const logs: string[] = [];
  page.on('console', (m) => logs.push(m.text()));
  const urls: string[] = [];
  page.on('request', (r) => urls.push(r.url()));

  // Signed out, a page of the app leads to sign-in, which remembers it.
  await page.goto('/contacts');
  await expect(page.getByRole('heading', { level: 1, name: 'Connexion' })).toBeVisible();
  await expect(page).toHaveURL(/\/login\?redirect=%2Fcontacts$/);
  await axe(page);

  // A wrong password.
  await page.getByLabel("Nom d'utilisateur").fill(username);
  await page.getByLabel('Mot de passe', { exact: true }).fill('not-the-password');
  await page.getByRole('button', { name: 'Se connecter', exact: true }).click();
  await expect(page.getByRole('alert')).toHaveText("Nom d'utilisateur ou mot de passe incorrect.");
  await axe(page);

  // The right one, a wrong code, then the right code: back on /contacts.
  await page.getByLabel('Mot de passe', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Se connecter', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Vérification en deux étapes' })).toBeVisible();
  await axe(page);
  const wrong = String((Number(totp(secret)) + 500_000) % 1_000_000).padStart(6, '0');
  await page.getByLabel('Code').fill(wrong);
  await page.getByRole('button', { name: 'Vérifier' }).click();
  await expect(page.getByRole('alert')).toContainText('Code incorrect');
  await page.getByLabel('Code').fill(await freshCode(secret, used));
  await page.getByRole('button', { name: 'Vérifier' }).click();
  await expect(page).toHaveURL(/\/contacts$/);
  await expect(page.getByRole('link', { name: 'Agenda' })).toBeVisible();

  // The session ends on the server while the app is open: the next call is a 401, sign-in says why,
  // and after signing in again the app is back on the page that was asked for.
  await page.request.post('/api/auth/logout', { headers: H, data: {} });
  await page.getByRole('link', { name: 'Agenda' }).click();
  await expect(page.getByRole('status')).toContainText('Votre session a expiré');
  await expect(page).toHaveURL(/\/login\?.*redirect=%2Fcalendar/);
  await signIn(page);
  await expect(page).toHaveURL(/\/calendar$/);

  // The session is locked on the server: the next call is a 423 and the lock screen shows; the PIN
  // gives the app back where it was.
  await call(page.request, 'POST', '/api/auth/lock-pin', { pin: PIN });
  await call(page.request, 'POST', '/api/auth/lock');
  await page.getByRole('link', { name: 'Contacts' }).click();
  await expect(page.getByText('Session verrouillée', { exact: true })).toBeVisible();
  await axe(page);
  await page.getByLabel('Code PIN').fill('0000');
  await page.getByLabel('Code PIN').press('Enter');
  await expect(page.getByRole('alert')).toHaveText(
    'Code incorrect. Encore 4 essais, puis la session se ferme.',
  );
  await page.getByLabel('Code PIN').fill(PIN);
  await page.getByLabel('Code PIN').press('Enter');
  await expect(page.getByText('Session verrouillée', { exact: true })).toBeHidden();
  await expect(page).toHaveURL(/\/contacts$/);

  // Nothing typed ever reached an address or the console.
  for (const secretText of [password, 'not-the-password', PIN]) {
    expect(urls.filter((u) => u.includes(encodeURIComponent(secretText)))).toEqual([]);
    expect(logs.filter((l) => l.includes(secretText))).toEqual([]);
  }
});
