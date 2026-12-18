import { connect } from '@plimail/lab';
import { asInvited, NO_ID, spendBudget, stored } from './helpers.ts';
import { type Ctx, defineFixtures } from './types.ts';

const account2 = (ctx: Ctx) => ({ id: stored<string>(ctx, 'account2') });
const alias = (ctx: Ctx) => ({ id: ctx.account.id, aliasId: stored<string>(ctx, 'alias') });

/**
 * Fixtures of the accounts routes, by route id. See e2e/README.md. A second account (lab mailbox
 * u4, only read) takes the changes; the bootstrap account only gets an alias.
 */
export default defineFixtures({
  'accounts.test': [
    {
      name: 'lab server',
      body: (ctx) => ({
        email_address: ctx.env.mail.address,
        imap_host: ctx.env.mail.host,
        imap_port: ctx.env.mail.imapPort,
        smtp_host: ctx.env.mail.host,
        smtp_port: ctx.env.mail.smtpPort,
        smtp_tls: 'none',
        auth_user: ctx.env.mail.user,
        auth_pass: ctx.env.mail.password,
      }),
      legacySkip: 'new route (#259): the old backend has none',
    },
    {
      name: 'saved account',
      body: (ctx) => ({ accountId: ctx.account.id }),
      legacySkip: 'new route (#259): the old backend has none',
    },
    {
      name: 'unknown account',
      body: { accountId: NO_ID },
      expectStatus: 404,
      legacySkip: 'new route (#259): the old backend has none',
    },
    {
      name: 'no password',
      body: (ctx) => ({ imap_host: ctx.env.mail.host, auth_user: ctx.env.mail.user }),
      expectStatus: 400,
      legacySkip: 'new route (#259): the old backend has none',
    },
    {
      // JMAP (the JMAP plan): refused before any discovery when there is nothing to sign in with.
      name: 'jmap without a secret',
      body: (ctx) => ({ protocol: 'jmap', email_address: ctx.env.mail.address }),
      expectStatus: 400,
      legacySkip: 'new route (#259): the old backend has none',
    },
  ],
  'accounts.create': [
    {
      name: 'jmap without a secret',
      body: (ctx) => ({ name: 'J', email_address: `jmap.${ctx.runId}@lab.test`, protocol: 'jmap' }),
      expectStatus: 400,
      legacySkip: 'JMAP accounts are new: the old backend stored the protocol without using it',
    },
    {
      name: 'unknown protocol',
      body: (ctx) => ({ name: 'P', email_address: `pop.${ctx.runId}@lab.test`, protocol: 'pop3' }),
      invalidInput: true,
      expectStatus: 400,
      legacySkip: 'the old backend stored any protocol string',
    },
    {
      name: 'imap',
      body: (ctx) => ({
        name: 'Lab second',
        email_address: `second.${ctx.runId}@lab.test`,
        imap_host: ctx.env.mail.host,
        imap_port: ctx.env.mail.imapPort,
        smtp_host: ctx.env.mail.host,
        smtp_port: ctx.env.mail.smtpPort,
        smtp_tls: 'none',
        // Another lab mailbox than the main account's: the old backend backs off per mailbox, and
        // reconnecting or deleting this account must not slow the main one down.
        auth_user: 'u4',
        auth_pass: ctx.env.mail.password,
      }),
      after: (ctx, body) => {
        ctx.store.set('account2', (body as { id: string }).id);
      },
    },
  ],
  'accounts.reorder': { body: (ctx) => ({ ids: [ctx.account.id, stored<string>(ctx, 'account2')] }) },
  // A domain looked up on the internet (DNS, ISPDB) is skipped; the best-known ones are answered with no lookup.
  'accounts.autodiscover': [
    {
      name: 'gmail.com, known without a lookup',
      body: { email: 'someone@gmail.com' },
      expectStatus: 200,
      legacySkip: 'the answer has `provider` and `oauthAvailable`, new with the single sign-in screen',
    },
    {
      name: 'not an address',
      body: { email: 'nobody' },
      expectStatus: 400,
    },
  ],
  'accounts.update': [
    { name: 'rename', params: account2, body: { name: 'Lab second, renamed', color: '#10b981' } },
    {
      // The engine reconnects with the wrong password and reports `account_error`; the next case restores it.
      name: 'wrong password',
      params: account2,
      body: { auth_pass: 'not-the-password' },
      after: async (ctx) => {
        await new Promise((resolve) => setTimeout(resolve, 3_000));
        const restored = await ctx.http.request('PUT', `/api/accounts/${stored<string>(ctx, 'account2')}`, {
          json: { auth_pass: ctx.env.mail.password },
        });
        if (restored.status !== 200) throw new Error(`restoring the password answered ${restored.status}`);
      },
    },
  ],
  'accounts.updateNotificationFolders': [
    {
      name: 'ok',
      params: account2,
      body: { folders: ['INBOX'] },
      legacySkip: 'new route (#275): the old backend has none',
    },
    {
      name: 'not a list',
      params: account2,
      body: { folders: 'INBOX' },
      invalidInput: true,
      expectStatus: 400,
      legacySkip: 'new route (#275): the old backend has none',
    },
    {
      name: 'unknown account',
      params: { id: NO_ID },
      body: { folders: ['INBOX'] },
      expectStatus: 404,
      legacySkip: 'new route (#275): the old backend has none',
    },
  ],
  'accounts.reconnect': [
    { name: 'background', params: account2 },
    { name: 'wait', params: account2, query: { wait: '1' } },
    {
      // 20 a minute per user, all accounts together, before the account lookup (specs/api/accounts.md).
      name: 'over the minute budget',
      params: { id: NO_ID },
      before: (ctx) => spendBudget(ctx, 'reconn', 'POST', `/api/accounts/${NO_ID}/reconnect`, 20),
      client: asInvited('reconn'),
      expectStatus: 429,
      legacySkip: 'new limit (#381): the old backend has none and answers 404 for the unknown account',
    },
  ],
  'accounts.listAliases': { params: (ctx) => ({ id: ctx.account.id }) },
  'accounts.createAlias': {
    params: (ctx) => ({ id: ctx.account.id }),
    body: (ctx) => ({ name: 'Contract alias', email: `alias.${ctx.runId}@lab.test` }),
    after: (ctx, body) => {
      ctx.store.set('alias', (body as { id: string }).id);
    },
  },
  'accounts.updateAlias': {
    params: alias,
    body: (ctx) => ({ name: 'Contract alias, renamed', email: `alias.${ctx.runId}@lab.test` }),
  },
  'accounts.deleteAlias': { params: alias },
  'accounts.reindex': {
    params: account2,
    // A folder the account has never synced: the walk of every folder fetches it and reports the backfill.
    before: async (ctx) => {
      const imap = await connect({ user: 'u4' });
      try {
        const path = `Contract-${ctx.runId}`;
        await imap.mailboxCreate(path);
        for (let n = 1; n <= 3; n++) {
          await imap.append(
            path,
            `From: a@contract.plimail.test\r\nTo: u4@lab.test\r\nSubject: backfill ${n} ${ctx.runId}\r\nMessage-ID: <backfill-${n}.${ctx.runId}@contract.plimail.test>\r\nDate: Wed, 02 Dec 2026 10:00:0${n} +0000\r\n\r\nBackfill ${n}\r\n`,
          );
        }
      } finally {
        await imap.logout();
      }
    },
  },
  'accounts.setSyncedFolders': [
    {
      name: 'every folder',
      params: (ctx) => ({ id: ctx.account.id }),
      body: async (ctx) => {
        // INBOX is always accepted: the list may still be empty when the folder list sync has not run yet
        const listed = (await ctx.http.get(`/api/accounts/${ctx.account.id}/folders`)).body;
        const folders = Array.isArray(listed) ? (listed as Array<{ path: string }>) : [];
        return { paths: [...new Set(['INBOX', ...folders.map((f) => f.path)])] };
      },
      legacySkip: 'new route (#49): the old backend has none',
    },
    {
      name: 'not found',
      params: { id: NO_ID },
      body: { paths: ['INBOX'] },
      expectStatus: 404,
      legacySkip: 'new route (#49): the old backend has none',
    },
    {
      name: 'unknown folder',
      params: (ctx) => ({ id: ctx.account.id }),
      body: { paths: ['INBOX', 'No such folder, contract'] },
      expectStatus: 400,
      legacySkip: 'new route (#49): the old backend has none',
    },
  ],
  // Address verification: no case sends a code (the run must not mail anyone); see coverage-allowlist.ts.
  'accounts.sendVerification': [
    {
      name: 'not found',
      params: { id: NO_ID },
      expectStatus: 404,
      legacySkip: 'new route: the old backend has none',
    },
  ],
  'accounts.confirmVerification': [
    {
      name: 'nothing sent',
      params: (ctx) => ({ id: ctx.account.id }),
      body: { code: '12345678' },
      expectStatus: 409,
      legacySkip: 'new route: the old backend has none',
    },
    {
      name: 'no code',
      params: (ctx) => ({ id: ctx.account.id }),
      body: {},
      invalidInput: true,
      expectStatus: 400,
      legacySkip: 'new route: the old backend has none',
    },
    {
      name: 'not found',
      params: { id: NO_ID },
      body: { code: '12345678' },
      expectStatus: 404,
      legacySkip: 'new route: the old backend has none',
    },
  ],
  'accounts.delete': { params: account2 },
});
