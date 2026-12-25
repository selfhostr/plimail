// The key of a send in a real Chromium, against the mock build: an answer cut on its way, « check_sent », the key
// kept by a reload, and the doubt that goes with a draft given to a window of its own.
import { expect, type Page, test } from '@playwright/test';

async function script(page: Page, words: string[]) {
  await page.addInitScript((w) => {
    (window as { __mockSendOutcomes?: string[] }).__mockSendOutcomes = [...w];
  }, words);
}

async function scriptScheduled(page: Page, words: string[]) {
  await page.addInitScript((w) => {
    (window as { __mockScheduledOutcomes?: string[] }).__mockScheduledOutcomes = [...w];
  }, words);
}

async function later(page: Page, label: string) {
  await page.getByRole('button', { name: 'Autres façons d’envoyer' }).click();
  await page.getByRole('menuitem', { name: 'Envoyer plus tard' }).click();
  await page.getByRole('menuitem', { name: label }).click();
}

async function fill(page: Page) {
  await page.goto('/mail');
  await page.getByRole('button', { name: 'Écrire' }).click();
  const pane = page.getByRole('region', { name: 'Nouveau message' });
  await pane.getByRole('combobox', { name: 'À' }).fill('mathieu@selfhostr.test');
  await page.keyboard.press('Enter');
  await pane.getByRole('textbox', { name: 'Objet' }).fill('Point');
  return pane;
}

const send = (pane: ReturnType<Page['getByRole']>) =>
  pane
    .getByRole('button', { name: /^Envoyer/ })
    .first()
    .click();

test('an answer cut on its way is a doubt: the corrected message is asked about', async ({ page }) => {
  await script(page, ['cut']);
  const keys: (string | undefined)[] = [];
  page.on('request', (r) => {
    if (r.method() === 'POST' && r.url().endsWith('/api/mail/send'))
      keys.push(r.headers()['x-idempotency-key']);
  });
  const pane = await fill(page);
  await send(pane);
  await expect(pane.getByRole('alert')).toBeVisible();
  await pane.getByRole('textbox', { name: 'Objet' }).fill('Point corrigé');
  await send(pane);
  await expect(page.getByText('Envoyer cette version aussi ?')).toBeVisible();
  expect(keys).toHaveLength(1);
  expect(keys[0]).toMatch(/^[0-9a-f-]{36}$/);
});

test('after check_sent the unchanged message is offered again, under a new key', async ({ page }) => {
  await script(page, ['checksent']);
  const keys: (string | undefined)[] = [];
  page.on('request', (r) => {
    if (r.method() === 'POST' && r.url().endsWith('/api/mail/send'))
      keys.push(r.headers()['x-idempotency-key']);
  });
  const pane = await fill(page);
  await send(pane);
  await expect(pane.getByRole('alert')).toContainText('vérifiez Envoyés');
  await send(pane);
  await expect(page.getByRole('heading', { name: 'Envoyer encore une fois ?' })).toBeVisible();
  await page.getByRole('button', { name: 'Envoyer encore' }).click();
  await expect.poll(() => keys.length).toBe(2);
  expect(keys[1]).not.toBe(keys[0]);
});

test('a reload keeps the key of a lost send, and the same message goes under it', async ({ page }) => {
  await script(page, ['lost']);
  const keys: (string | undefined)[] = [];
  page.on('request', (r) => {
    if (r.method() === 'POST' && r.url().endsWith('/api/mail/send'))
      keys.push(r.headers()['x-idempotency-key']);
  });
  const pane = await fill(page);
  await send(pane);
  await expect(pane.getByRole('alert')).toBeVisible();
  await page.waitForTimeout(500);
  await page.reload();
  // The app starts first (the user, the accounts, the preferences), then the kept message comes back: on a slow
  // machine that takes longer than one wait of a few seconds, so the test waits for the app to settle, not longer.
  await page.waitForLoadState('networkidle');
  const back = page.getByRole('region', { name: 'Nouveau message' });
  await expect(back.getByRole('textbox', { name: 'Objet' })).toHaveValue('Point');
  await send(back);
  await expect.poll(() => keys.length).toBe(2);
  expect(keys[1]).toBe(keys[0]);
});

test('a message given to a window of its own goes on with the doubt of a lost send', async ({
  page,
  context,
}) => {
  await script(page, ['lost']);
  const keys: (string | undefined)[] = [];
  context.on('request', (r) => {
    if (r.method() === 'POST' && r.url().endsWith('/api/mail/send'))
      keys.push(r.headers()['x-idempotency-key']);
  });
  const pane = await fill(page);
  await send(pane);
  await expect(pane.getByRole('alert')).toBeVisible();
  const opened = context.waitForEvent('page');
  await pane.getByRole('button', { name: 'Ouvrir dans une nouvelle fenêtre' }).click();
  const popup = await opened;
  await expect(popup.getByRole('textbox', { name: 'Objet' })).toHaveValue('Point');
  await send(popup.getByRole('region', { name: 'Nouveau message' }));
  await expect.poll(() => keys.length).toBe(2);
  expect(keys[1]).toBe(keys[0]);
  await expect(popup.getByRole('alertdialog')).toHaveCount(0);
});

test('a scheduled mail deleted meanwhile is not taken for scheduled: the message stays', async ({ page }) => {
  await scriptScheduled(page, ['cancelled']);
  const pane = await fill(page);
  await later(page, 'Demain matin, 8:00');
  await expect(pane.getByRole('alert')).toContainText('annulée ou a échoué');
  await expect(pane.getByRole('textbox', { name: 'Objet' })).toHaveValue('Point');
});

test('« Dans 1 heure » chosen again after a lost answer goes under the same key and hour, with no question', async ({
  page,
}) => {
  await scriptScheduled(page, ['lost']);
  const seen: { clientKey: string; sendAt: string }[] = [];
  page.on('request', (r) => {
    if (r.method() === 'POST' && r.url().endsWith('/api/mail/scheduled'))
      seen.push(r.postDataJSON() as { clientKey: string; sendAt: string });
  });
  await page.clock.setFixedTime(new Date('2026-12-01T09:00:00'));
  const pane = await fill(page);
  await later(page, 'Dans 1 heure');
  await expect(pane.getByRole('alert')).toBeVisible();
  await page.clock.setFixedTime(new Date('2026-12-01T09:01:00'));
  await later(page, 'Dans 1 heure');
  await expect.poll(() => seen.length).toBe(2);
  expect(seen[1]).toEqual(seen[0]);
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
});
