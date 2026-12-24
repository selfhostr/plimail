import fs from 'node:fs';
import path from 'node:path';
import { expect, type Locator, type Page, test } from '@playwright/test';
import { config } from '../src/config.ts';
import { appendMessages } from '../src/imap-seed.ts';
import { ensureCalendar, imapDate, RESET_FOLDERS } from '../src/lab.ts';
import { type Expected, ScreenRecorder } from '../src/smoke.ts';

// The screen tour (#25): every screen and panel of the frontend, opened once, on a backend that may already
// have the tour's user. Each screen is judged on its own (src/smoke.ts): no /api 5xx, no uncaught
// exception, no error screen or error toast. The report and the screenshots go to SMOKE_OUT.

const OUT = path.resolve(process.env.SMOKE_OUT ?? 'test-results/smoke');
const FOLDER = 'Smoke folder';
const PIN = '2468';
/** The calendar is not emptied between tours: the event is this run's. */
const EVENT = `Smoke event ${Date.now().toString(36)}`;
/**
 * A second lab mailbox, so that the unified inbox shows (the frontend lists it from two accounts on).
 * Only its INBOX is read. The default is fine on the tour's private Dovecot (smoke.compose.yml).
 */
const SECOND_USER = process.env.SMOKE_SECOND_LAB_USER ?? 'u6';

/** Error answers the frontend gets on purpose, everywhere in the tour. */
const EXPECTED: Expected[] = [
  { status: 409, route: 'POST /api/pgp/keys', why: 'V1.1-empty, v1-1-empty.md#pgpaddkey' },
  { status: 404, route: 'GET /api/secure-messages', why: 'removed, v1-1-empty.md#securemessageslist' },
  { status: 404, route: 'GET /api/admin/ai', why: 'removed, v1-1-empty.md#aiadmingetconfig' },
  { status: 503, route: 'GET /api/auth/push/vapid-key', why: 'no VAPID key set, auth.md#authpushvapidkey' },
  { status: 404, route: 'GET /api/contacts/photo', why: 'no photo for the sender, contacts.md' },
];

/** The tour's mailbox: a thread of two, a message with an attachment, and a few plain ones. */
async function seed(): Promise<void> {
  const to = config.mail.address;
  const day = (n: number) => new Date(Date.now() - n * 86_400_000);
  const date = (d: Date) => d.toUTCString().replace('GMT', '+0000');
  const plain = (id: string, from: string, subject: string, body: string, d: Date, extra = '') =>
    `From: ${from}\nTo: ${to}\nSubject: ${subject}\nMessage-ID: <${id}@lab.test>\nDate: ${date(d)}\n${extra}` +
    `Content-Type: text/plain; charset=utf-8\n\n${body}\n`;
  const dates = [day(6), day(5), day(4), day(3), day(2), day(1)];
  const messages = [
    plain('smoke-t1', 'alice@lab.test', 'Smoke thread', 'First message of the thread.', dates[0] as Date),
    plain(
      'smoke-t2',
      'bob@lab.test',
      'Re: Smoke thread',
      'Second message of the thread.',
      dates[1] as Date,
      'In-Reply-To: <smoke-t1@lab.test>\nReferences: <smoke-t1@lab.test>\n',
    ),
    `From: carol@lab.test\nTo: ${to}\nSubject: Smoke attachment\nMessage-ID: <smoke-a@lab.test>\nDate: ${date(dates[2] as Date)}\n` +
      'MIME-Version: 1.0\nContent-Type: multipart/mixed; boundary="b1"\n\n--b1\nContent-Type: text/plain; charset=utf-8\n\n' +
      'See the attached notes.\n--b1\nContent-Type: text/plain; name="notes.txt"\nContent-Disposition: attachment; filename="notes.txt"\n\n' +
      'Some notes.\n--b1--\n',
    plain('smoke-s', 'dave@lab.test', 'Smoke snooze', 'Snooze this one.', dates[3] as Date),
    plain('smoke-p', 'erin@lab.test', 'Smoke print', 'Print this one.', dates[4] as Date),
    plain('smoke-u', 'frank@lab.test', 'Smoke unread', 'Still unread.', dates[5] as Date),
  ];
  await appendMessages({
    ...config.imapSeed,
    // Snoozed holds what an earlier tour snoozed (created on the first snooze).
    empty: config.resetMailbox ? [...RESET_FOLDERS, 'Snoozed'] : [],
    messages,
    internalDates: dates.map(imapDate),
  });
}

/** The settings panel is open when its search box is. */
function settingsSearch(page: Page): Locator {
  return page.getByPlaceholder('Search settings…');
}

async function openSettings(page: Page): Promise<void> {
  if (await settingsSearch(page).isVisible()) return;
  await page.getByText(config.username, { exact: true }).first().click();
  await page.getByText('Settings', { exact: true }).click();
  await settingsSearch(page).waitFor();
}

async function closeSettings(page: Page): Promise<void> {
  if (await settingsSearch(page).isVisible())
    await page.getByRole('button', { name: 'Close' }).first().click();
}

/** A tab of the settings panel's side list; `nth` for the labels used twice ("Accounts"). */
function settingsTab(page: Page, label: string, nth = 0): Locator {
  return page.getByRole('button', { name: label, exact: true }).nth(nth);
}

/** The context menu of a message row. */
async function rowMenu(page: Page, subject: string): Promise<void> {
  await closeSettings(page);
  await page.getByText(subject, { exact: true }).first().click({ button: 'right' });
}

/** The reading pane's "More" menu. */
async function paneMenu(page: Page, item: string): Promise<void> {
  await page.getByRole('button', { name: 'More', exact: true }).last().click();
  await page.getByRole('menu').getByText(item, { exact: true }).click();
}

async function showMail(page: Page): Promise<void> {
  await closeSettings(page);
  await page.getByRole('button', { name: 'Mail', exact: true }).first().click();
}

/** A folder of the tour's account, or a view of the sidebar (Snoozed, Scheduled, All Inboxes). */
async function sidebarFolder(page: Page, name: string): Promise<void> {
  await showMail(page);
  const item = page.locator('nav[data-mailbox-sidebar]').getByText(name, { exact: true }).first();
  if (!(await item.isVisible())) {
    // Unfold the account's folder tree: the arrow button at the end of its row.
    await page
      .locator('nav[data-mailbox-sidebar]')
      .getByText(config.mail.address, { exact: true })
      .locator('xpath=ancestor::div[@data-mailbox-row][1]//button')
      .last()
      .click();
  }
  await item.click();
}

/** Opens the composer and fills it; `to` is optional. */
async function compose(page: Page, subject: string, body: string, to?: string): Promise<void> {
  await showMail(page);
  await page.getByRole('button', { name: 'Compose', exact: true }).first().click();
  if (to) {
    await page.getByPlaceholder('recipient@example.com').fill(to);
    await page.keyboard.press('Enter');
  }
  await page.getByPlaceholder('Subject', { exact: true }).fill(subject);
  await page.locator('[contenteditable=true]').first().click();
  await page.keyboard.type(body);
}

test('screen tour: every screen of the frontend on the backend under test', async ({ browser }) => {
  test.setTimeout(15 * 60_000);
  await seed();
  await ensureCalendar(config.caldavHostUrl);

  const context = await browser.newContext({
    baseURL: config.baseURL,
    viewport: { width: 1400, height: 900 },
    locale: 'en-US',
    timezoneId: 'UTC',
    acceptDownloads: true,
  });
  // window.print() would block a headless run.
  await context.addInitScript(() => {
    (globalThis as unknown as { print: () => void }).print = () => {};
  });
  const page = await context.newPage();
  // A virtual authenticator (Chromium DevTools protocol) for the passkey screens.
  const cdp = await context.newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
    },
  });
  page.setDefaultTimeout(Number(process.env.SMOKE_STEP_TIMEOUT_MS ?? 20_000));
  const rec = new ScreenRecorder(page, OUT, EXPECTED);
  // SMOKE_ONLY=<regex>: run only the matching screens (plus sign in and the mail account, always run).
  const only = process.env.SMOKE_ONLY ? new RegExp(process.env.SMOKE_ONLY, 'i') : null;
  const always = /^(sign in|settings: security|settings: mail accounts)/;
  const screen: typeof rec.screen = (name, open, opts) =>
    !only || only.test(name) || always.test(name) ? rec.screen(name, open, opts) : Promise.resolve();

  try {
    await screen(
      'sign in or register',
      async () => {
        const status = page.waitForResponse((r) => r.url().includes('/api/auth/registration-status'));
        await page.goto('/');
        const open = ((await (await status).json()) as { open?: boolean }).open === true;
        if (open) await page.getByRole('button', { name: 'Register' }).click();
        await page.locator('input[autocomplete^=username]').fill(config.username);
        await page.locator('input.mf-password-input').fill(config.password);
        const submit = page.getByRole('button', { name: /^(Create account|Sign in)$/ });
        await submit.first().click();
        await page.getByPlaceholder('Search…').waitFor();
      },
      {
        expected: [{ status: 401, route: 'GET /api/auth/me', why: 'signed out: the login page asks first' }],
      },
    );

    await screen('settings: security (admin host settings, 2FA, passkeys)', async () => {
      await openSettings(page);
      // The switches show their saved state only once the settings are loaded.
      const loaded = page.waitForResponse((r) => r.url().endsWith('/api/admin/settings'));
      await settingsTab(page, 'Security').click();
      await loaded;
      await page.waitForTimeout(500);
      // « Confirm it is you » (specs/api/admin.md#adminbackupreauth), which this frontend knows nothing of.
      await page.request.post('/api/admin/backup/confirm', {
        headers: { 'X-Requested-With': 'Plimail' },
        data: { password: config.password },
      });
      for (const label of ['Allow private / local hosts', 'Allow insecure TLS', 'Allow non-standard ports']) {
        const toggle = page.getByText(label, { exact: true }).locator('xpath=../preceding-sibling::button');
        // The switch has no aria state: its knob sits at 18px when on.
        if ((await toggle.locator('span').getAttribute('style'))?.includes('left: 18px')) continue;
        const saved = page.waitForResponse(
          (r) => r.url().includes('/api/admin/settings') && r.request().method() !== 'GET',
        );
        await toggle.click();
        await saved;
        await expect(toggle.locator('span')).toHaveAttribute('style', /left: 18px/);
      }
      await expect(page.getByText(/Two-factor|Authenticator/i).first()).toBeVisible();
      await expect(page.getByText(/Passkey/i).first()).toBeVisible();
    });

    await screen('settings: 2FA setup (QR code, then cancel)', async () => {
      const setup = page.waitForResponse((r) => r.url().endsWith('/api/totp/setup'));
      await page.getByRole('button', { name: 'Set up', exact: true }).click();
      expect((await setup).status()).toBe(200);
      await page.getByRole('button', { name: /Next: verify code/ }).waitFor();
      await page.getByRole('button', { name: 'Cancel', exact: true }).last().click();
    });

    await screen('settings: add a passkey (virtual authenticator)', async () => {
      await page.getByRole('button', { name: 'Add a passkey' }).click();
      await page
        .getByText('Confirm with your Plimail password.')
        .locator('xpath=following::input[1]')
        .fill(config.password);
      const verified = page.waitForResponse((r) => r.url().endsWith('/api/passkeys/registration/verify'));
      await page.getByRole('button', { name: 'Continue', exact: true }).click();
      expect((await verified).status()).toBe(201);
      await expect(page.getByText(/never used/).first()).toBeVisible();
    });

    await screen('settings: set a screen-lock PIN', async () => {
      const change = page.getByRole('button', { name: /^(Set|Change) PIN$/ });
      await change.click();
      await page.getByPlaceholder('New PIN (4–6 digits)').fill(PIN);
      await page.getByPlaceholder('Confirm PIN').fill(PIN);
      const current = page.getByPlaceholder(/Current PIN/);
      if (await current.isVisible()) await current.fill(PIN);
      const saved = page.waitForResponse((r) => r.url().endsWith('/api/auth/lock-pin'));
      await page
        .getByText('Screen lock', { exact: true })
        .locator('xpath=..')
        .getByRole('button', { name: 'Save', exact: true })
        .click();
      expect((await saved).status()).toBe(200);
    });

    await screen('settings: privacy', async () => {
      await page.getByRole('button', { name: 'Privacy', exact: true }).click();
    });

    await screen('settings: mail accounts, add the two lab mailboxes', async () => {
      await openSettings(page);
      await settingsTab(page, 'Accounts').click();
      await page.waitForTimeout(1500);
      for (const [name, user] of [
        ['Smoke', config.imapSeed.user],
        ['Smoke 2', SECOND_USER],
      ] as const) {
        const address = `${user}@lab.test`;
        if (await page.getByText(address).first().isVisible()) continue;
        await page.getByText('Add account', { exact: true }).last().click();
        await page.getByRole('button', { name: /Other \(IMAP\)/ }).click();
        const port = (n: number) =>
          page
            .locator('label', { hasText: /^\s*Port\s*$/ })
            .nth(n)
            .locator('xpath=following-sibling::input');
        await page.getByPlaceholder('e.g. Work Gmail').fill(name);
        await page.getByPlaceholder('you@example.com').fill(address);
        await page.getByPlaceholder('imap.gmail.com').fill(config.mail.imapHost);
        await port(0).fill(config.mail.imapPort);
        await page.getByPlaceholder('Usually your email address').fill(user);
        await page.getByPlaceholder('App password').fill(config.imapSeed.password);
        await page.getByPlaceholder('smtp.gmail.com').fill(config.mail.smtpHost);
        await port(1).fill(config.mail.smtpPort);
        await page.getByRole('button', { name: 'Add account', exact: true }).last().click();
        await page.getByRole('button', { name: 'Dismiss' }).click();
        await expect(page.getByText(address).first()).toBeVisible();
      }
    });

    const tabs: [string, number?, string[]?][] = [
      ['Signatures'],
      ['Rules'],
      ['Server filters'],
      ['Out of office'],
      ['Categories'],
      ['Protected messages'],
      ['Encryption (PGP)'],
      ['Accounts', 1],
      ['Calendars'],
      ['Appearance'],
      ['Behavior'],
      ['Notifications'],
      ['Shortcuts'],
      ['AI Actions'],
      ['AI Assistant'],
      ['Users'],
      ['Single Sign-On'],
      ['Email providers'],
      ['Backup'],
      ['About'],
    ];
    for (const [label, nth] of tabs) {
      await screen(`settings: ${label}${nth ? ` (${nth + 1})` : ''}`, async () => {
        await openSettings(page);
        await settingsTab(page, label, nth).click();
      });
      // Sub-tabs of a tab.
      const subs: Record<string, string[]> = {
        Rules: ['Block List'],
        Appearance: ['Layout', 'Language & Font'],
        Users: ['System Email'],
      };
      for (const sub of subs[label] ?? []) {
        await screen(`settings: ${label} > ${sub}`, async () => {
          await page.getByRole('button', { name: sub, exact: true }).first().click();
        });
      }
    }

    await screen('settings: signatures, create one', async () => {
      await settingsTab(page, 'Signatures').click();
      await page
        .getByRole('button', { name: /New signature|Add signature/ })
        .first()
        .click();
      await page.getByPlaceholder('e.g. Work, Short, Formal').fill('Smoke signature');
      await page.locator('[data-signature-form] [contenteditable=true]').click();
      await page.keyboard.type('Regards, smoke');
      await page.getByRole('button', { name: 'Save', exact: true }).first().click();
      await expect(page.getByText('Smoke signature').first()).toBeVisible();
    });

    await screen('settings: users, send an invitation (lab Mailpit)', async () => {
      await openSettings(page);
      await settingsTab(page, 'Users').click();
      await page.getByPlaceholder('email@example.com').fill('smoke-invitee@lab.test');
      const invited = page.waitForResponse(
        (r) => r.url().includes('/api/admin/invite') && r.request().method() === 'POST',
      );
      await page.getByRole('button', { name: 'Send invite' }).click();
      expect((await invited).status()).toBeLessThan(300);
    });

    await screen('settings: users, edit a user', async () => {
      await page
        .getByText(config.username, { exact: true })
        .last()
        .locator('xpath=ancestor::div[.//button][1]//button')
        .last()
        .click();
      await expect(page.getByText(`Edit ${config.username}`)).toBeVisible();
      await page.getByRole('button', { name: 'Cancel', exact: true }).last().click();
    });

    await screen('profile: edit profile', async () => {
      await showMail(page);
      await page.getByText(config.username, { exact: true }).first().click();
      await page.getByText('Edit Profile', { exact: true }).first().click();
      await page.getByText('Display name').first().waitFor();
      await page.keyboard.press('Escape');
      const cancel = page.getByRole('button', { name: 'Cancel' });
      if (await cancel.isVisible()) await cancel.click();
    });

    await screen('mail: unified inbox (All Inboxes)', async () => {
      await sidebarFolder(page, 'All Inboxes');
      await expect(page.getByText('Smoke unread', { exact: true }).first()).toBeVisible({ timeout: 60_000 });
    });

    await screen('mail: account INBOX', async () => {
      await sidebarFolder(page, 'Inbox');
      await expect(page.getByText('Smoke print', { exact: true }).first()).toBeVisible();
    });

    await screen('mail: read a message with an attachment', async () => {
      await page.getByText('Smoke attachment', { exact: true }).first().click();
      await expect(page.getByText('See the attached notes.').last()).toBeVisible();
      await expect(page.getByText('notes.txt').first()).toBeVisible();
    });

    await screen('mail: thread view (conversation pane)', async () => {
      await openSettings(page);
      await settingsTab(page, 'Appearance').click();
      await page.getByRole('button', { name: 'Layout', exact: true }).first().click();
      await page.getByText('Reading pane', { exact: true }).first().click();
      await sidebarFolder(page, 'Inbox');
      await page.getByText('Smoke thread', { exact: true }).first().click();
      await expect(page.getByText('First message of the thread.').last()).toBeVisible();
      await expect(page.getByText('Second message of the thread.').last()).toBeVisible();
    });

    await screen('mail: download .eml', async () => {
      await page.getByText('Smoke print', { exact: true }).first().click();
      await expect(page.getByText('Print this one.').last()).toBeVisible();
      const download = page.waitForEvent('download');
      await paneMenu(page, 'Download .eml');
      const file = await download;
      expect(file.suggestedFilename()).toMatch(/\.eml$/);
      expect(fs.readFileSync((await file.path()) as string, 'utf8')).toContain(
        'Message-ID: <smoke-p@lab.test>',
      );
    });

    await screen('mail: print', async () => {
      // The frontend writes the message into a new window and prints that one.
      const popup = context.waitForEvent('page');
      await paneMenu(page, 'Print');
      const printed = await popup;
      await expect(printed.getByText('Print this one.')).toBeVisible();
      await printed.screenshot({ path: path.join(OUT, 'print-window.png') });
      await printed.close();
    });

    await screen('mail: full headers', async () => {
      await paneMenu(page, 'View full headers');
      await expect(page.getByText('Full Headers')).toBeVisible();
      await expect(page.getByText('<smoke-p@lab.test>')).toBeVisible();
      await page
        .getByRole('button', { name: 'Copy raw' })
        .locator('xpath=following-sibling::button')
        .first()
        .click();
    });

    await screen('mail: snooze a message', async () => {
      await rowMenu(page, 'Smoke snooze');
      await page.getByText('Snooze', { exact: true }).last().click();
      await page.getByText('Tomorrow morning', { exact: true }).first().click();
      await expect(page.getByText('Message snoozed').first()).toBeVisible();
    });

    await screen('mail: Snoozed view, unsnooze', async () => {
      await sidebarFolder(page, 'Snoozed');
      // The view loads its list after the click: a menu opened on the row it replaces goes away.
      await expect(async () => {
        await page.keyboard.press('Escape');
        await rowMenu(page, 'Smoke snooze');
        await page.getByText('Unsnooze', { exact: true }).first().click({ timeout: 3000 });
      }).toPass({ timeout: 20_000 });
      await expect(page.getByText('Unsnoozed').first()).toBeVisible();
      await sidebarFolder(page, 'Inbox');
      await expect(page.getByText('Smoke snooze', { exact: true }).first()).toBeVisible();
    });

    await screen('mail: advanced search (operators)', async () => {
      await sidebarFolder(page, 'Inbox');
      const search = page.getByPlaceholder('Search…');
      const cases: [string, string][] = [
        ['from:carol', 'Smoke attachment'],
        ['has:attachment', 'Smoke attachment'],
        ['is:unread', 'Smoke unread'],
        ['subject:thread in:all', 'Smoke thread'],
        ['-from:alice smoke', 'Smoke print'],
        ['before:2099-01-01 after:2000-01-01', 'Smoke print'],
      ];
      for (const [q, hit] of cases) {
        await search.fill(q);
        await page.keyboard.press('Enter');
        await expect(page.getByText(`Search: "${q}"`)).toBeVisible();
        await expect(page.getByText(hit).first()).toBeVisible();
      }
      await search.fill('');
      await page.keyboard.press('Escape');
    });

    await screen('mail: compose, save a draft', async () => {
      await compose(page, 'Smoke draft', 'Draft body.');
      const saved = page.waitForResponse(
        (r) => r.url().endsWith('/api/mail/draft') && r.request().method() !== 'GET',
      );
      await page.getByRole('button', { name: 'Save draft' }).click();
      expect((await saved).status()).toBe(200);
      await page
        .getByText('New Message', { exact: true })
        .locator('xpath=..//button[@title="Close"]')
        .click();
    });

    await screen('mail: Drafts folder, open the draft', async () => {
      await sidebarFolder(page, 'Drafts');
      // The first click can land while the list is still being refreshed after the save.
      await expect(async () => {
        await page.getByText('Smoke draft', { exact: true }).first().click();
        await expect(page.getByPlaceholder('Subject', { exact: true })).toHaveValue('Smoke draft', {
          timeout: 3000,
        });
      }).toPass({ timeout: 20_000 });
    });

    await screen('mail: send later (the draft)', async () => {
      await page.getByPlaceholder('recipient@example.com').fill('boss@lab.test');
      await page.keyboard.press('Enter');
      await page.getByPlaceholder('Subject', { exact: true }).fill('Smoke scheduled');
      const scheduled = page.waitForResponse(
        (r) => r.url().endsWith('/api/mail/scheduled') && r.request().method() === 'POST',
      );
      await page.getByRole('button', { name: 'Send options' }).click();
      await page.getByRole('menu').getByText('Tomorrow morning').click();
      expect((await scheduled).status()).toBe(201);
      await expect(page.getByText(/^Scheduled for /).first()).toBeVisible();
    });

    await screen('mail: Scheduled view', async () => {
      await sidebarFolder(page, 'Scheduled');
      await expect(page.getByText('To: boss@lab.test').first()).toBeVisible();
    });

    await screen('mail: Drafts folder after scheduling', async () => {
      await sidebarFolder(page, 'Drafts');
      await expect(page.getByText('This folder has no messages')).toBeVisible();
    });

    await screen('mail: create a folder', async () => {
      await sidebarFolder(page, 'Inbox');
      await page.getByText('New folder', { exact: true }).first().click();
      await page.keyboard.type(FOLDER);
      const created = page.waitForResponse(
        (r) => r.url().endsWith('/api/mail/folders') && r.request().method() === 'POST',
      );
      await page.keyboard.press('Enter');
      expect((await created).status()).toBe(200);
      await page.getByText(FOLDER, { exact: true }).first().click();
    });

    await screen('mail: rename a folder', async () => {
      await page.getByText(FOLDER, { exact: true }).first().click({ button: 'right' });
      await page.getByText('Rename', { exact: true }).click();
      await page.keyboard.press('ControlOrMeta+a');
      await page.keyboard.type(`${FOLDER} 2`);
      const renamed = page.waitForResponse((r) => r.url().endsWith('/api/mail/folders/rename'));
      await page.keyboard.press('Enter');
      expect((await renamed).status()).toBe(200);
      await page.getByText(`${FOLDER} 2`, { exact: true }).first().click();
    });

    await screen('mail: delete a folder', async () => {
      await page.getByText(`${FOLDER} 2`, { exact: true }).first().click({ button: 'right' });
      await page.getByText('Delete folder', { exact: true }).click();
      const deleted = page.waitForResponse((r) => r.url().endsWith('/api/mail/folders/delete'));
      await page.getByRole('button', { name: 'Delete', exact: true }).last().click();
      expect((await deleted).status()).toBe(200);
      await expect(page.getByText(`${FOLDER} 2`, { exact: true })).toHaveCount(0);
    });

    for (const folder of ['Sent', 'Trash', 'Archive', 'Spam']) {
      await screen(`mail: ${folder} folder`, async () => {
        await sidebarFolder(page, folder);
      });
    }

    await screen('contacts: list', async () => {
      await showMail(page);
      await page.getByRole('button', { name: 'Contacts', exact: true }).first().click();
      await page.getByPlaceholder('Search contacts…').first().waitFor();
    });

    await screen('contacts: create and edit', async () => {
      await page
        .getByRole('button', { name: /^\+? ?New$/ })
        .first()
        .click();
      await page
        .getByText('Display name', { exact: true })
        .locator('xpath=following-sibling::input')
        .fill('Smoke Contact');
      await page.getByPlaceholder('email@example.com').first().fill('smoke.contact@lab.test');
      await page.getByRole('button', { name: 'Save', exact: true }).first().click();
      await expect(page.getByText('smoke.contact@lab.test').first()).toBeVisible();
      await page.getByRole('button', { name: 'Edit', exact: true }).first().click();
      await page
        .getByText('Organization', { exact: true })
        .locator('xpath=following-sibling::input')
        .fill('Smoke Org');
      const saved = page.waitForResponse(
        (r) => /\/api\/contacts\//.test(r.url()) && r.request().method() === 'PATCH',
      );
      await page.getByRole('button', { name: 'Save', exact: true }).first().click();
      expect((await saved).status()).toBe(200);
    });

    await screen('contacts: groups', async () => {
      await page.getByText('Groups', { exact: true }).first().click();
      await expect(page.getByText(/No groups yet|members/).first()).toBeVisible();
    });

    await screen('calendar: connect a CalDAV calendar', async () => {
      await page.getByRole('button', { name: 'Calendar', exact: true }).first().click();
      const connect = page.getByRole('button', { name: 'Connect a calendar' });
      await page.waitForTimeout(1500);
      if (!(await connect.isVisible())) return;
      await connect.click();
      await page.getByLabel('Server URL').fill(config.caldavUrl);
      await page.getByLabel('Username').fill(config.caldavUser);
      await page.locator('input[autocomplete=new-password]').fill(config.caldavPassword);
      const connected = page.waitForResponse(
        (r) => r.url().endsWith('/api/calendar/accounts') && r.request().method() === 'POST',
      );
      await page.locator('form').getByRole('button', { name: 'Connect', exact: true }).click();
      expect((await connected).status()).toBe(200);
      await expect(page.getByText('Add an account')).toBeVisible();
      await page.getByRole('button', { name: 'Close' }).first().click();
    });

    for (const view of ['Day', 'Week', 'Month', 'Agenda']) {
      await screen(`calendar: ${view} view`, async () => {
        await page.getByRole('button', { name: view, exact: true }).first().click();
      });
    }

    await screen('calendar: create an event', async () => {
      await page.getByRole('button', { name: 'New event' }).click();
      await page.getByLabel('Title', { exact: true }).fill(EVENT);
      const start = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
      await page.getByLabel('Start', { exact: true }).fill(`${start}T10:00`);
      await page.getByLabel('End', { exact: true }).fill(`${start}T11:00`);
      const created = page.waitForResponse(
        (r) => r.url().endsWith('/api/calendar/events') && r.request().method() === 'POST',
      );
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      expect((await created).status()).toBe(200);
    });

    await screen('calendar: edit the event', async () => {
      await page.getByRole('button', { name: 'Agenda', exact: true }).first().click();
      await page.getByText(EVENT).first().click();
      await page.getByRole('button', { name: 'Edit', exact: true }).first().click();
      await page.getByLabel('Location', { exact: true }).fill('Room 9');
      const saved = page.waitForResponse(
        (r) => /\/api\/calendar\/events\//.test(r.url()) && r.request().method() === 'PATCH',
      );
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      expect((await saved).status()).toBe(200);
    });

    await screen('calendar: delete the event', async () => {
      await page.getByText(EVENT).first().click();
      const deleted = page.waitForResponse(
        (r) => /\/api\/calendar\/events\//.test(r.url()) && r.request().method() === 'DELETE',
      );
      await page.getByRole('button', { name: 'Delete', exact: true }).first().click();
      const confirm = page.getByRole('button', { name: /^Delete/ }).last();
      if (await confirm.isVisible()) await confirm.click().catch(() => {});
      expect((await deleted).status()).toBe(200);
    });

    await screen('command palette', async () => {
      await showMail(page);
      await page.keyboard.press('ControlOrMeta+k');
      await page.waitForTimeout(500);
      await page.keyboard.press('Escape');
    });

    await screen(
      'sign out, sign in with the passkey',
      async () => {
        await showMail(page);
        // The login page offers the passkey in the username field's suggestions, and the virtual
        // authenticator answers that at once: the sign-in may happen without a click.
        const verified = page.waitForResponse((r) => r.url().endsWith('/api/passkeys/login/verify'));
        await page.getByText(config.username, { exact: true }).first().click();
        await page.getByText('Sign out', { exact: true }).click();
        const button = page.getByRole('button', { name: 'Sign in with a passkey' });
        let done = false;
        verified.then(
          () => {
            done = true;
          },
          () => {},
        );
        await Promise.race([verified, button.waitFor()]);
        await page.waitForTimeout(1000);
        if (!done) await button.click();
        expect((await verified).status()).toBe(200);
        await page.getByPlaceholder('Search…').waitFor();
      },
      { expected: [{ status: 401, route: 'GET /api/auth/me', why: 'signed out' }] },
    );

    await screen('lock screen, unlock with the PIN', async () => {
      // A sign-in answers the user without `hasLockPin` (only /api/auth/me has it, as in the old
      // backend), so the Lock item shows after a reload.
      await page.reload();
      await page.getByPlaceholder('Search…').waitFor();
      await showMail(page);
      await page.getByText(config.username, { exact: true }).first().click();
      await page.getByText('Lock', { exact: true }).click();
      const unlocked = page.waitForResponse((r) => r.url().endsWith('/api/auth/unlock'));
      await page.locator('input[type=password]').first().fill(PIN);
      await page.keyboard.press('Enter');
      expect((await unlocked).status()).toBe(200);
      await page.getByPlaceholder('Search…').waitFor();
    });
  } finally {
    rec.write();
    await context.close();
  }
  const failed = rec.results.filter((r) => r.status === 'fail').map((r) => r.screen);
  expect(failed, `screens that failed (see ${path.join(OUT, 'report.md')})`).toEqual([]);
});
