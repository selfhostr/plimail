// The compose journey on a real backend: write, attach, send, undo, send again, then check in the lab's
// Mailpit that exactly one message went out, with its file. Mailpit only: the account's SMTP is the lab's,
// and every address is on `example.test`. Run by `playwright.lab.config.ts`.
import { type APIRequestContext, expect, test } from '@playwright/test';
import { chooseFrom, fromPicker } from './fromPicker.ts';

const env = (name: string, fallback?: string) => {
  const v = process.env[name] ?? fallback;
  if (v === undefined) throw new Error(`${name} is required`);
  return v;
};
const MAILPIT = env('PLIMAIL_LAB_MAILPIT_URL'); // e.g. http://localhost:18025
const SMTP_HOST = env('PLIMAIL_LAB_SMTP_HOST', '127.0.0.1');
const SMTP_PORT = Number(env('PLIMAIL_LAB_SMTP_PORT'));
const USER = { username: 'compose-lab', password: 'compose-lab-password-1' };
const FROM = 'compose-lab@example.test';
const TO = 'destinataire@example.test';
const headers = { 'X-Requested-With': 'Plimail' };

async function signIn(request: APIRequestContext) {
  let res = await request.post('/api/auth/login', { data: USER, headers });
  if (res.status() === 401) {
    // The API is started with SETUP_CODE (e2e/README.md).
    const data = { ...USER, setupCode: process.env.SETUP_CODE ?? 'lab-setup-code' };
    res = await request.post('/api/auth/register', { data, headers });
  }
  expect(res.status(), await res.text()).toBe(200);
}

async function ensureAccount(request: APIRequestContext) {
  const confirmed = await request.post('/api/admin/backup/confirm', {
    data: { password: USER.password },
    headers,
  });
  expect(confirmed.status(), await confirmed.text()).toBe(200);
  const settings = await request.patch('/api/admin/settings', {
    data: { allow_private_hosts: true, allow_insecure_tls: true, allow_nonstandard_ports: true },
    headers,
  });
  expect(settings.status(), await settings.text()).toBe(200);
  const list = (await (await request.get('/api/accounts')).json()) as { email_address: string }[];
  if (list.some((a) => a.email_address === FROM)) return;
  const created = await request.post('/api/accounts', {
    headers,
    data: {
      name: 'Labo',
      sender_name: 'Compose Lab',
      email_address: FROM,
      imap_host: SMTP_HOST,
      imap_port: 1143,
      smtp_host: SMTP_HOST,
      smtp_port: SMTP_PORT,
      smtp_tls: 'none',
      auth_user: FROM,
      auth_pass: 'lab',
    },
  });
  expect(created.status(), await created.text()).toBe(200);
}

type Found = { messages: { ID: string; Subject: string; Attachments: number }[] };

async function inMailpit(request: APIRequestContext, subject: string): Promise<Found['messages']> {
  const res = await request.get(`${MAILPIT}/api/v1/search`, { params: { query: `subject:"${subject}"` } });
  return ((await res.json()) as Found).messages;
}

test('write, attach, send, undo, send again: one message reaches Mailpit', async ({ page }) => {
  test.setTimeout(90_000);
  await signIn(page.request);
  await ensureAccount(page.request);
  const subject = `Compose lab ${Date.now()}`;

  await page.goto('/mail');
  await page.getByRole('button', { name: 'Écrire' }).click();
  const pane = page.getByRole('region', { name: 'Nouveau message' });
  await expect(fromPicker(pane)).toBeVisible();
  await chooseFrom(page, pane, `Labo · ${FROM}`);
  await pane.getByRole('combobox', { name: 'À' }).fill(TO);
  await page.keyboard.press('Enter');
  await expect(pane.getByRole('button', { name: `Retirer ${TO}` })).toBeVisible();
  await pane.getByRole('textbox', { name: 'Objet' }).fill(subject);
  await pane.getByRole('textbox', { name: 'Corps du message' }).click();
  await page.keyboard.type('Message du labo, envoyé deux fois, parti une seule.');
  await pane.locator('input[type="file"]').setInputFiles({
    name: 'checklist-G3.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from('%PDF-1.4\n%lab\n'),
  });
  await expect(pane.getByRole('list', { name: 'Pièces jointes' })).toContainText('checklist-G3.pdf');

  await page.keyboard.press('ControlOrMeta+Enter');
  const bar = page.getByRole('status').filter({ hasText: 'Envoyé' });
  await expect(bar).toContainText('Envoyé·Annuler');
  await bar.getByRole('button', { name: 'Annuler' }).click();
  const back = page.getByRole('region', { name: 'Nouveau message' });
  await expect(back.getByRole('textbox', { name: 'Objet' })).toHaveValue(subject);
  // Undone: nothing went out.
  await page.waitForTimeout(12_000);
  expect(await inMailpit(page.request, subject)).toHaveLength(0);

  await back.getByRole('button', { name: /^Envoyer/ }).click();
  await expect(bar).toContainText('Envoyé·Annuler');
  await expect(bar).toBeHidden({ timeout: 15_000 });
  await expect.poll(async () => (await inMailpit(page.request, subject)).length, { timeout: 20_000 }).toBe(1);
  await page.waitForTimeout(3_000);
  const found = await inMailpit(page.request, subject);
  expect(found).toHaveLength(1);
  expect(found[0]?.Attachments).toBe(1);
  await expect(page.getByRole('region', { name: 'Nouveau message' })).toBeHidden();
});
