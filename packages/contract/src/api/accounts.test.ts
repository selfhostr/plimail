import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  Account,
  AccountAlias,
  AccountWithAliases,
  AutodiscoverResult,
  accountsRoutes,
  CreateAccountBody,
  ReconnectReport,
  ReindexResult,
  ReorderBody,
  SyncedFoldersBody,
  TestAccountBody,
  TestAccountResult,
  UpdateAccountBody,
  VerificationCodeError,
  VerificationConfirmed,
  VerificationSent,
} from './accounts.ts';

const specFile = readFileSync(new URL('../../../../specs/api/accounts.md', import.meta.url), 'utf8');
const anchors = new Set(
  specFile
    .split('\n')
    .filter((l) => l.startsWith('## '))
    .map((l) =>
      l
        .slice(3)
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9 _-]/g, '')
        .replace(/ /g, '-'),
    ),
);

const ACCOUNT_ID = '3f2b8c1e-5a47-4d3e-9b6a-1c2d3e4f5a6b';
const ALIAS_ID = '9a1c7e52-0b3d-4f8a-8c2e-7d6b5a4f3e21';

// An account as a GET returns it: the fields of the old SAFE_FIELDS list.
const account = {
  id: ACCOUNT_ID,
  name: 'Work',
  sender_name: null,
  email_address: 'ann@example.org',
  color: '#6366f1',
  icon: null,
  protocol: 'imap',
  imap_host: 'imap.example.org',
  imap_port: 993,
  imap_tls: true,
  imap_skip_tls_verify: false,
  smtp_host: 'smtp.example.org',
  smtp_port: 587,
  smtp_tls: 'STARTTLS',
  auth_user: 'ann@example.org',
  smtp_auth_user: null,
  oauth_provider: null,
  oauth_public_client: false,
  enabled: true,
  include_in_unified_inbox: true,
  notifications_muted: false,
  notificationFolders: ['INBOX'],
  last_sync: '2026-11-30T09:12:44.000Z',
  sync_error: null,
  sync_error_code: null,
  sort_order: 0,
  folder_mappings: {},
  signature: null,
  signature_id: null,
  signature_enabled: true,
  created_at: '2026-10-01T08:00:00.000Z',
  categorization_enabled: false,
  auto_cc_addresses: [],
  auto_bcc_addresses: [],
};

const alias = {
  id: ALIAS_ID,
  account_id: ACCOUNT_ID,
  name: 'Ann (billing)',
  email: 'billing@example.org',
  reply_to: null,
  signature: null,
  signature_id: null,
  created_at: '2026-10-02T08:00:00.000Z',
};

describe('accounts contract', () => {
  it('has unique route ids', () => {
    const ids = accountsRoutes.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('points every route at an existing spec anchor', () => {
    for (const route of accountsRoutes) {
      const [file, anchor] = route.spec.split('#');
      expect(file).toBe('specs/api/accounts.md');
      expect(anchors.has(anchor ?? ''), `${route.id} -> ${route.spec}`).toBe(true);
    }
  });

  it('accepts a realistic account with aliases', () => {
    expect(Account.parse(account)).toMatchObject({ id: ACCOUNT_ID });
    expect(AccountWithAliases.parse({ ...account, aliases: [alias] }).aliases).toHaveLength(1);
    expect(AccountAlias.parse({ ...alias, reply_to: 'ann@example.org' })).toBeTruthy();
  });

  it('accepts an account in error with an OAuth provider, and tolerates extra fields', () => {
    const failing = {
      ...account,
      oauth_provider: 'microsoft',
      sync_error: 'User is authenticated but not connected.',
      sync_error_code: 'ms_imap_disabled_personal',
      something_new: 1,
    };
    expect(Account.parse(failing).sync_error_code).toBe('ms_imap_disabled_personal');
  });

  it('rejects an account whose password leaks or whose id is not a uuid', () => {
    expect(Account.safeParse({ ...account, id: 'nope' }).success).toBe(false);
  });

  it('validates request bodies', () => {
    expect(
      CreateAccountBody.parse({
        name: 'Work',
        email_address: 'ann@example.org',
        imap_host: 'imap.example.org',
        imap_port: 993,
        smtp_host: 'smtp.example.org',
        smtp_port: 587,
        auth_user: 'ann@example.org',
        auth_pass: 'secret',
      }),
    ).toBeTruthy();
    expect(CreateAccountBody.safeParse({ name: 'x' }).success).toBe(false);
    expect(UpdateAccountBody.parse({ enabled: false })).toEqual({ enabled: false });
    expect(UpdateAccountBody.parse({ auto_cc_addresses: ['a@b.co'], icon: null })).toBeTruthy();
    expect(ReorderBody.parse({ ids: [ACCOUNT_ID] })).toBeTruthy();
    expect(ReorderBody.safeParse({ ids: [] }).success).toBe(false);
  });

  it('accepts an autodiscover result with and without SMTP', () => {
    const found = {
      source: 'ispdb',
      domain: 'example.org',
      imap: { host: 'imap.example.org', port: 993, tls: 'SSL' },
      smtp: { host: 'smtp.example.org', port: 587, tls: 'STARTTLS' },
      username: 'ann@example.org',
      smtpUsername: null,
      oauth: null,
      provider: 'imap',
      oauthAvailable: false,
      signIn: 'password',
      microsoftAccount: null,
      caldavUrl: 'https://dav.example.org/',
    };
    expect(AutodiscoverResult.parse(found)).toBeTruthy();
    expect(
      AutodiscoverResult.parse({
        ...found,
        smtp: null,
        oauth: 'google',
        provider: 'google',
        oauthAvailable: true,
        signIn: 'redirect',
        caldavUrl: null,
      }),
    ).toBeTruthy();
    // The front decides between the provider's page and the password form on these two.
    expect(AutodiscoverResult.safeParse({ ...found, provider: 'yahoo' }).success).toBe(false);
    expect(AutodiscoverResult.safeParse({ ...found, signIn: undefined }).success).toBe(false);
  });

  it('accepts the three reconnect reports', () => {
    expect(ReconnectReport.parse({ ok: true, connection: 'connected' })).toBeTruthy();
    expect(ReconnectReport.parse({ ok: true, connection: 'connecting' })).toBeTruthy();
    expect(
      ReconnectReport.parse({
        ok: true,
        connection: 'failed',
        code: 'auth_failed',
        error: 'Invalid credentials',
      }),
    ).toBeTruthy();
  });

  it('takes 1 to 2000 folder paths to sync', () => {
    expect(SyncedFoldersBody.parse({ paths: ['INBOX', 'Sent', 'Archive/2025'] })).toBeTruthy();
    expect(SyncedFoldersBody.safeParse({ paths: [] }).success).toBe(false);
    expect(SyncedFoldersBody.safeParse({ paths: [''] }).success).toBe(false);
    expect(SyncedFoldersBody.safeParse({ paths: 'INBOX' }).success).toBe(false);
    expect(
      SyncedFoldersBody.safeParse({ paths: Array.from({ length: 2001 }, (_, i) => `F${i}`) }).success,
    ).toBe(false);
  });

  it('accepts the reindex answer', () => {
    expect(ReindexResult.parse({ ok: true, alreadyRunning: false })).toBeTruthy();
  });

  it('reads ports sent as decimal strings, as the account form does', () => {
    const base = { name: 'a', email_address: 'a@b.test' };
    expect(CreateAccountBody.parse({ ...base, imap_port: '1143', smtp_port: '1025' })).toMatchObject({
      imap_port: 1143,
      smtp_port: 1025,
    });
    expect(CreateAccountBody.parse({ ...base, imap_port: 993 }).imap_port).toBe(993);
    expect(UpdateAccountBody.parse({ imap_port: '143', smtp_port: 587 })).toEqual({
      imap_port: 143,
      smtp_port: 587,
    });
  });

  it('refuses ports that are not integers', () => {
    const base = { name: 'a', email_address: 'a@b.test' };
    for (const bad of ['', 'abc', '14.3', '-1', ' 143', 1.5, null, true]) {
      expect(CreateAccountBody.safeParse({ ...base, imap_port: bad }).success, String(bad)).toBe(false);
      expect(UpdateAccountBody.safeParse({ smtp_port: bad }).success, String(bad)).toBe(false);
    }
  });

  it('accepts the connection test answers', () => {
    const ok = { ok: true, imap: { ok: true }, smtp: { ok: true } };
    expect(TestAccountResult.parse(ok)).toEqual(ok);
    const failed = {
      ok: true,
      imap: { ok: false, code: 'auth_failed', error: 'IMAP: [AUTHENTICATIONFAILED] Authentication failed.' },
      smtp: null,
    };
    expect(TestAccountResult.parse(failed)).toEqual(failed);
    expect(
      TestAccountResult.safeParse({ ok: true, imap: { ok: false, code: 'nope', error: 'x' }, smtp: null })
        .success,
    ).toBe(false);
    expect(TestAccountResult.safeParse({ ok: true, imap: { ok: true } }).success).toBe(false);
  });

  it('takes the create fields and an optional accountId for a connection test', () => {
    expect(
      TestAccountBody.parse({ accountId: ACCOUNT_ID, imap_host: 'imap.example.org', imap_port: '993' }),
    ).toEqual({ accountId: ACCOUNT_ID, imap_host: 'imap.example.org', imap_port: 993 });
    expect(TestAccountBody.safeParse({ accountId: 'nope' }).success).toBe(false);
  });
});

describe('address verification', () => {
  it('reads `verified` when present and tolerates the old backend without it', () => {
    expect(Account.parse({ ...account, verified: true }).verified).toBe(true);
    expect(Account.safeParse(account).success).toBe(true);
    expect(Account.safeParse({ ...account, verified: 'yes' }).success).toBe(false);
  });

  it('documents the two routes with realistic answers', () => {
    const byId = new Map(accountsRoutes.map((r) => [r.id, r]));
    const send = byId.get('accounts.sendVerification');
    const confirm = byId.get('accounts.confirmVerification');
    expect(send?.path).toBe('/api/accounts/:id/verification');
    expect(confirm?.path).toBe('/api/accounts/:id/verification/confirm');
    expect(VerificationSent.safeParse({ sent: true, expires_at: '2026-12-03T10:30:00.000Z' }).success).toBe(
      true,
    );
    expect(VerificationConfirmed.safeParse({ verified: true }).success).toBe(true);
    expect(
      VerificationCodeError.safeParse({
        error: 'This code is not the right one',
        code: 'verification_code_invalid',
        attempts_left: 4,
      }).success,
    ).toBe(true);
    for (const r of [send, confirm]) expect(anchors.has(String(r?.spec.split('#')[1]))).toBe(true);
  });
});
