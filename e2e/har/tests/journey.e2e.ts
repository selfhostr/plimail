import fs from 'node:fs';
import path from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import { config } from '../src/config.ts';
import { addWebSocketsToHar, type WsFrame } from '../src/har-ws.ts';
import { countSentMail, ensureCalendar, seedMailbox, waitForSentMail } from '../src/lab.ts';
import { freshTotpCode } from '../src/totp.ts';

const HAR_PATH = path.resolve(config.rawDir, 'journey.har');
const REPLY_SUBJECT = 'Re: Lab report question';

// Keep only what the backend serves: the REST API and the WebSocket. Static assets stay out.
const API_OR_WS = /\/(api|ws)(\/|\?|$)/;

async function signIn(page: Page, secret: string, lastCode?: string): Promise<string> {
  await page.goto('/');
  await page.locator('input[autocomplete^=username]').fill(config.username);
  await page.locator('input.mf-password-input').fill(config.password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.getByText('Two-factor auth').waitFor();
  // The legacy backend rejects the code if it arrives before the session holding the pending login is saved.
  await page.waitForTimeout(1500);
  const code = await freshTotpCode(secret, lastCode);
  await page.getByPlaceholder('000000').fill(code);
  await page.getByRole('button', { name: 'Verify' }).click();
  await page.getByPlaceholder('Search…').waitFor();
  return code;
}

test('journey: 2FA login, mail account, read, reply, undo send, move, delete, search, calendar event', async ({
  browser,
}) => {
  fs.mkdirSync(path.dirname(HAR_PATH), { recursive: true });
  fs.rmSync(HAR_PATH, { force: true });

  await seedMailbox();
  await ensureCalendar(config.caldavHostUrl);

  const context = await browser.newContext({
    baseURL: config.baseURL,
    viewport: { width: 1400, height: 900 },
    locale: 'en-US',
    timezoneId: 'UTC',
    recordHar: { path: HAR_PATH, content: 'embed', mode: 'full', urlFilter: API_OR_WS },
  });
  const page = await context.newPage();
  // A step that waits for something that never comes fails on its own, well before the test timeout,
  // so the finally below still saves what was recorded (a timed-out test loses the HAR).
  page.setDefaultTimeout(60_000);

  const sockets: { url: string; openedAt: number; frames: WsFrame[] }[] = [];
  page.on('websocket', (ws) => {
    const socket = { url: ws.url(), openedAt: Date.now(), frames: [] as WsFrame[] };
    sockets.push(socket);
    const keep = (direction: 'send' | 'receive') => (e: { payload: string | Buffer }) =>
      socket.frames.push({
        direction,
        time: Date.now(),
        binary: typeof e.payload !== 'string',
        data: typeof e.payload === 'string' ? e.payload : e.payload.toString('base64'),
      });
    ws.on('framesent', keep('send'));
    ws.on('framereceived', keep('receive'));
  });

  let secret = '';
  let lastCode = '';

  // Keep what was recorded even when a step fails: a partial replay still feeds the differential.
  try {
    await test.step('register the first user (admin)', async () => {
      await page.goto('/');
      const register = page.getByRole('button', { name: 'Register' });
      await expect(register, 'registration is closed: the journey needs a fresh database').toBeVisible();
      await register.click();
      await page.locator('input[autocomplete^=username]').fill(config.username);
      await page.locator('input.mf-password-input').fill(config.password);
      // The old backend sometimes answers the first requests after the sign-up with 401: the session is
      // not stored yet. The page then stays signed out, and the account exists, so the journey cannot go
      // on: stop with a clear message, a fresh backend and another run fix it.
      const sessionLost = page
        .waitForResponse((r) => r.url().endsWith('/api/auth/preferences') && r.status() === 401)
        .then(() => 'lost')
        .catch(() => new Promise<string>(() => {}));
      await page.getByRole('button', { name: 'Create account' }).click();
      const outcome = await Promise.race([
        page
          .getByPlaceholder('Search…')
          .waitFor()
          .then(() => 'ok'),
        sessionLost,
      ]);
      expect(
        outcome,
        'the backend refused the session it had just created: start a fresh one and run again',
      ).toBe('ok');
    });

    await test.step('open settings and turn on the authenticator app', async () => {
      await page.getByText(config.username, { exact: true }).first().click();
      await page.getByText('Settings', { exact: true }).click();
      await page.getByRole('button', { name: 'Security' }).first().click();
      const [setup] = await Promise.all([
        page.waitForResponse((r) => r.url().endsWith('/api/totp/setup')),
        page.getByRole('button', { name: 'Set up' }).click(),
      ]);
      secret = ((await setup.json()) as { secret: string }).secret;
      await page.getByRole('button', { name: /Next: verify code/ }).click();
      lastCode = await freshTotpCode(secret);
      await page.getByPlaceholder('000000').fill(lastCode);
      // The server also asks for the password there (specs/api/auth.md#totpenable); this frontend sends the code alone.
      await page.route('**/api/totp/enable', (r) =>
        r.continue({ postData: { ...r.request().postDataJSON(), password: config.password } }),
      );
      await page.getByRole('button', { name: 'Enable 2FA' }).click();
      await expect(page.getByText('Two-factor authentication enabled.')).toBeVisible();
    });

    await test.step('allow the lab (private host, plain IMAP, ports 143 and 1025)', async () => {
      // « Confirm it is you », which this frontend knows nothing of. The authenticator is too new: the password counts.
      await page.request.post('/api/admin/backup/confirm', {
        headers: { 'X-Requested-With': 'Plimail' },
        data: { password: config.password },
      });
      for (const label of ['Allow private / local hosts', 'Allow insecure TLS', 'Allow non-standard ports']) {
        const saved = page.waitForResponse(
          (r) => r.url().includes('/api/admin/settings') && r.request().method() !== 'GET',
        );
        await page.getByText(label, { exact: true }).locator('xpath=../preceding-sibling::button').click();
        await saved;
      }
      await page.getByRole('button', { name: 'Close' }).click();
    });

    await test.step('sign out and sign in again with a TOTP code', async () => {
      await page.getByText(config.username, { exact: true }).first().click();
      await page.getByText('Sign out', { exact: true }).click();
      await page.locator('input[autocomplete^=username]').waitFor();
      lastCode = await signIn(page, secret, lastCode);
    });

    await test.step('add the lab mail account', async () => {
      // The form reads the mail policy (GET /api/admin/settings) when it opens, and parses the port as a
      // number until the policy says non-standard ports are allowed: type it only once the policy is in,
      // or `imap_port` is sent as a number or a string depending on timing.
      const policy = page.waitForResponse(
        (r) => r.url().endsWith('/api/admin/settings') && r.request().method() === 'GET',
      );
      await page.getByRole('button', { name: 'Add account' }).first().click();
      await page.getByRole('button', { name: /Other \(IMAP\)/ }).click();
      await policy;
      const port = (n: number) =>
        page
          .locator('label', { hasText: /^\s*Port\s*$/ })
          .nth(n)
          .locator('xpath=following-sibling::input');
      await page.getByPlaceholder('e.g. Work Gmail').fill('Lab u1');
      await page.getByPlaceholder('you@example.com').fill(config.mail.address);
      await page.getByPlaceholder('imap.gmail.com').fill(config.mail.imapHost);
      await port(0).fill(config.mail.imapPort);
      await page.getByPlaceholder('Usually your email address').fill(config.imapSeed.user);
      await page.getByPlaceholder('App password').fill(config.imapSeed.password);
      await page.getByPlaceholder('smtp.gmail.com').fill(config.mail.smtpHost);
      await port(1).fill(config.mail.smtpPort);
      await page.getByRole('button', { name: 'Add account', exact: true }).last().click();
      // The account form lives in the settings panel, with an offer to add the account's calendars.
      await page.getByRole('button', { name: 'Dismiss' }).click();
      await page.getByRole('button', { name: 'Close' }).click();
      await expect(page.getByText('Quarterly meeting agenda').first()).toBeVisible({ timeout: 45_000 });
    });

    await test.step('read a message', async () => {
      await page.getByText('Lab report question').first().click();
      await expect(page.getByText('could you send me the lab report').last()).toBeVisible();
    });

    await test.step('reply, undo the send, then really send', async () => {
      await page.getByRole('button', { name: 'Reply', exact: true }).first().click();
      await page.getByRole('button', { name: 'Discard' }).waitFor();
      await page.locator('[contenteditable=true]').first().click();
      // Not "attached": that word makes the app ask about a missing attachment.
      await page.keyboard.type('Thanks, the report follows tomorrow.');
      const sentBefore = await countSentMail(REPLY_SUBJECT);
      await page.getByRole('button', { name: 'Send', exact: true }).click();
      await page.getByRole('button', { name: 'Undo' }).click();
      // Undo keeps the compose window open with the text still in it.
      await expect(page.getByRole('button', { name: 'Undo' })).toBeHidden();
      await expect(page.getByText('Thanks, the report follows tomorrow.').first()).toBeVisible();

      await page.getByRole('button', { name: 'Send', exact: true }).click();
      await expect(page.getByText(`Sending "${REPLY_SUBJECT}"…`).first()).toBeVisible();
      await waitForSentMail(REPLY_SUBJECT, sentBefore);
    });

    await test.step('move a message to Archive', async () => {
      await page.getByText('Archive me').first().click();
      const moved = page.waitForResponse((r) => r.url().endsWith('/api/mail/messages/bulk-move'), {
        timeout: 30_000,
      });
      await page.getByRole('button', { name: 'Move', exact: true }).last().click();
      await page.getByText('Archive', { exact: true }).last().click();
      await expect(page.getByText('Message moved').first()).toBeVisible();
      await moved;
    });

    await test.step('delete a message', async () => {
      await page.getByText('Delete me').first().click();
      const deleted = page.waitForResponse(
        (r) =>
          r.request().method() !== 'GET' &&
          /\/api\/mail\/messages\//.test(r.url()) &&
          !r.url().endsWith('bulk-read'),
        { timeout: 30_000 },
      );
      await page.getByRole('button', { name: 'Delete', exact: true }).last().click();
      await expect(page.getByText('Message deleted').first()).toBeVisible();
      await deleted;
    });

    await test.step('search', async () => {
      await page.getByPlaceholder('Search…').fill('Quarterly');
      await page.keyboard.press('Enter');
      await expect(page.getByText('Search: "Quarterly"')).toBeVisible();
      await expect(page.getByText('Quarterly meeting agenda').first()).toBeVisible();
    });

    await test.step('connect the CalDAV calendar and create an event', async () => {
      await page.getByRole('button', { name: 'Calendar', exact: true }).click();
      await page.getByRole('button', { name: 'Connect a calendar' }).click();
      await page.getByLabel('Server URL').fill(config.caldavUrl);
      await page.getByLabel('Username').fill(config.caldavUser);
      await page.locator('input[autocomplete=new-password]').fill(config.caldavPassword);
      const connected = page.waitForResponse(
        (r) => r.url().endsWith('/api/calendar/accounts') && r.request().method() === 'POST',
      );
      await page.locator('form').getByRole('button', { name: 'Connect', exact: true }).click();
      expect((await connected).status(), 'the backend could not reach the CalDAV server').toBe(200);
      await expect(page.getByText('Add an account')).toBeVisible();
      await page.getByRole('button', { name: 'Close' }).click();
      await page.getByRole('button', { name: 'New event' }).click();
      await page.getByLabel('Title', { exact: true }).fill('Lab review');
      await page.getByLabel('Start', { exact: true }).fill('2026-12-03T10:00');
      await page.getByLabel('End', { exact: true }).fill('2026-12-03T11:00');
      await page.getByLabel('Location', { exact: true }).fill('Room 4');
      const created = page.waitForResponse(
        (r) => r.url().endsWith('/api/calendar/events') && r.request().method() === 'POST',
      );
      // The frontend lists the events again once the event is saved: wait for that answer and for the
      // network to settle, or closing the context aborts it and the recording differs from run to run.
      const refetched = page.waitForResponse(
        (r) => /\/api\/calendar\/events\?/.test(r.url()) && r.request().method() === 'GET',
      );
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      expect((await created).status()).toBe(200);
      // Its whole body: a context closed while the body is still coming records the call without one.
      await (await refetched).body();
      await page.waitForLoadState('networkidle');
    });
  } finally {
    await context.close();
    addWebSocketsToHar(HAR_PATH, sockets);
  }
  expect(sockets.length, 'the page never opened /ws').toBeGreaterThan(0);
});
