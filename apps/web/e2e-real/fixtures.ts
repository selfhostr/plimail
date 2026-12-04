// `stack`: the API, its database and the admin, once per worker. `mailbox`: a lab mailbox of its own, added
// as an account, per test. `page`: signed in as the admin, with every /api answer and /ws frame held
// against the contract and every uncaught error of the page collected; the test fails on any of them.
import { test as base, expect } from '@playwright/test';
import { type Drift, watchContract } from './contract.ts';
import { Mailbox } from './mailbox.ts';
import { admin, apiLogTail, baseURL, type Stack, startStack, stopStack, xhr } from './stack.ts';

export const test = base.extend<{ mailbox: Mailbox }, { stack: Stack }>({
  stack: [
    // biome-ignore lint/correctness/noEmptyPattern: Playwright reads the fixtures a function asks for.
    async ({}, use, workerInfo) => {
      const stack = await startStack(workerInfo.workerIndex);
      await use(stack);
      await stopStack(stack);
    },
    { scope: 'worker', timeout: 120_000 },
  ],

  mailbox: async ({ stack }, use, testInfo) => {
    test.skip(
      stack.api.fakeEngine,
      'apps/api tourne sur le moteur factice (FakeMailEngine) : rien ne va au serveur IMAP du labo (#149).',
    );
    const mailbox = new Mailbox(stack.http);
    try {
      await mailbox.addAccount();
      await use(mailbox);
    } finally {
      if (testInfo.status !== testInfo.expectedStatus) {
        await testInfo.attach('api.log', { body: apiLogTail(stack, 200), contentType: 'text/plain' });
      }
      await mailbox.dispose();
    }
  },

  page: async ({ page, stack }, use, testInfo) => {
    const signedIn = await page.request.post('/api/auth/login', { data: admin, headers: xhr });
    expect(signedIn.ok(), `sign-in: ${signedIn.status()}`).toBe(true);
    const contract = watchContract(page, new URL(baseURL).origin);
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error' && /does not match the contract/.test(msg.text())) {
        errors.push(`console: ${msg.text()}`);
      }
      if (msg.type() === 'warning' && /^ws: ignored frame/.test(msg.text()))
        errors.push(`console: ${msg.text()}`);
    });
    await use(page);
    const drifts: Drift[] = await contract.drifts();
    if (drifts.length > 0 || errors.length > 0) {
      await testInfo.attach('drifts.json', {
        body: JSON.stringify({ drifts, errors }, null, 2),
        contentType: 'application/json',
      });
      if (testInfo.status === testInfo.expectedStatus)
        await testInfo.attach('api.log', { body: apiLogTail(stack, 200) });
    }
    expect.soft(drifts, 'answers of the API that break @plimail/contract').toEqual([]);
    expect.soft(errors, 'errors of the page').toEqual([]);
  },
});

export { expect };

/** The row of a message in the list, by its subject. */
export function row(page: import('@playwright/test').Page, subject: string) {
  return page
    .getByRole('region', { name: 'Liste des mails' })
    .locator('[data-row]')
    .filter({ hasText: subject });
}

/** The INBOX of the (only) account in the left column, by its unread count: `'2 non lus'`, `'1 non lu'`. */
export function inboxLink(page: import('@playwright/test').Page, unread: string) {
  return page
    .getByRole('navigation', { name: 'Boîtes aux lettres' })
    .getByRole('link', { name: `Réception ${unread}`, exact: true });
}

/** Stars or unstars a message with the Favori button of the row's hover bar (the row's own star hides under it). */
export async function toggleStar(page: import('@playwright/test').Page, subject: string) {
  const r = row(page, subject);
  await r.hover();
  const star = r.getByRole('button', { name: /^(Ajouter aux favoris|Retirer des favoris)/ });
  const before = await star.getAttribute('aria-pressed');
  await star.click();
  await expect(r.getByRole('button', { name: /^(Ajouter aux favoris|Retirer des favoris)/ })).toHaveAttribute(
    'aria-pressed',
    before === 'true' ? 'false' : 'true',
  );
}
