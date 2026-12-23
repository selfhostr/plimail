import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import { adminRoutes, BackupManifest, BackupRestoreResult } from './admin.ts';

const ROOT = new URL('../../../../', import.meta.url);

/** GitHub's heading anchor: lower case, punctuation other than `-` and `_` dropped, spaces to `-`. */
function anchors(specPath: string): Set<string> {
  const text = readFileSync(new URL(specPath, ROOT), 'utf8');
  const found = new Set<string>();
  for (const line of text.split('\n')) {
    const m = /^#{1,6} (.+)$/.exec(line);
    if (m?.[1])
      found.add(
        m[1]
          .trim()
          .toLowerCase()
          .replace(/[^\w\- ]/g, '')
          .replace(/ /g, '-'),
      );
  }
  return found;
}

const OK = { ok: true };
const BACKUP_ID = '3f2b8c1e-7a4d-4e9b-9c1f-2d3e4f5a6b7c';
const HASH = 'a'.repeat(64);

/** One realistic answer per route, taken from what the old backend sends. */
const examples: Record<string, [number, unknown]> = {
  'admin.listUsers': [
    200,
    {
      users: [
        {
          id: '6f1c2a4e-3b7d-4c1a-9e2f-0a1b2c3d4e5f',
          username: 'rox',
          created_at: '2026-01-04T10:00:00.000Z',
          avatar: null,
          isAdmin: true,
          totpEnabled: true,
          lastSeenAt: '2026-11-30T18:22:41.000Z',
          recoveryEmail: null,
          hasPassword: true,
          aiEnabled: true,
        },
      ],
      total: 1,
    },
  ],
  'admin.updateUser': [400, { error: 'Cannot remove your own admin status' }],
  'admin.createUser': [409, { error: 'Username already taken' }],
  'admin.revokeUserSessions': [200, { ok: true, revoked: 2 }],
  'admin.deleteUser': [200, OK],
  'admin.verifyAllAddresses': [200, { started: true, accounts: 15 }],
  'admin.disableUserTotp': [400, { error: 'Use your account settings to manage your own 2FA.' }],
  'admin.setUserPassword': [400, { error: 'Password must be at least 8 characters' }],
  'admin.listUserIdentities': [200, { identities: [] }],
  'admin.unlinkUserIdentity': [404, { error: 'Identity not found' }],
  'admin.getSettings': [
    200,
    {
      settings: {
        registration_open: 'false',
        internal_auth_disabled: 'false',
        mfa_enforcement: 'off',
        mfa_device_trust: '30d',
        auth_max_attempts: '10',
        auth_window_minutes: '15',
      },
    },
  ],
  'admin.updateSettings': [
    400,
    { error: 'Cannot disable password login: no enabled SSO providers are configured.' },
  ],
  'admin.getAuthEvents': [
    200,
    {
      events: [
        {
          id: '42',
          event_type: 'login_fail',
          username: 'rox',
          user_id: '6f1c2a4e-3b7d-4c1a-9e2f-0a1b2c3d4e5f',
          actor_username: null,
          ip: '192.0.2.10',
          success: false,
          created_at: '2026-11-30T18:22:41.000Z',
        },
      ],
      total: 1,
    },
  ],
  'admin.exportAuthEvents': [429, { error: 'Too many downloads. Try again later.' }],
  'admin.listInvites': [
    200,
    {
      invites: [
        {
          id: '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d',
          email: 'new@example.com',
          token: 'a'.repeat(64),
          created_at: '2026-11-28T08:00:00.000Z',
          expires_at: '2026-12-05T08:00:00.000Z',
          used_at: null,
          used_by_username: null,
        },
      ],
      total: 1,
    },
  ],
  'admin.createInvite': [
    200,
    {
      ok: true,
      inviteUrl: `https://mail.example.com/register?invite=${'a'.repeat(64)}`,
      emailSent: false,
      emailError: 'Mail server error. Check your SMTP account settings.',
    },
  ],
  'admin.deleteInvite': [200, OK],
  'admin.getSystemEmail': [
    200,
    {
      config: {
        host: 'smtp.example.com',
        port: 587,
        tls: 'STARTTLS',
        user: 'noreply@example.com',
        pass: '••••••••',
        fromName: 'Plimail',
        fromEmail: 'noreply@example.com',
      },
    },
  ],
  'admin.saveSystemEmail': [400, { error: 'SMTP host and username are required' }],
  'admin.testSystemEmail': [400, { error: 'No system email configured' }],
  'admin.deleteSystemEmail': [200, OK],
  'admin.listOidcProviders': [200, { providers: [] }],
  'admin.createOidcProvider': [400, { error: 'Single sign-on is not available on this server.' }],
  'admin.updateOidcProvider': [404, { error: 'Provider not found' }],
  'admin.deleteOidcProvider': [404, { error: 'Provider not found' }],
  'admin.backupReauth': [200, { reauth: 'password', confirmedUntil: null }],
  'admin.backupConfirm': [200, { confirmedUntil: '2026-12-04T10:05:00.000Z' }],
  'admin.backupCheck': [200, OK],
  'admin.backupPrepare': [
    200,
    {
      token: 'Zq3x5b1JrVb7w0yF4cX2aQ8m9dTn6sKpLhE1uGvRj0o',
      expiresAt: '2026-12-04T10:01:00.000Z',
      filename: 'plimail-backup-2026-12-04T10-00-00.tar.gz',
      backupId: BACKUP_ID,
      size: 48211,
      includesSecrets: true,
      counts: { user: 2, account: 3 },
      warnings: [{ code: 'passkeys_excluded', message: 'Passkeys are not in backups.' }],
    },
  ],
  'admin.backupDownload': [404, { error: 'This download link expired or was used.', code: 'token_unknown' }],
  'admin.backupRestore': [
    200,
    {
      dryRun: true,
      mode: 'replace',
      backupId: BACKUP_ID,
      createdAt: '2026-12-04T10:00:00.000Z',
      app: { name: 'plimail', version: '0.4.0' },
      includesSecrets: true,
      counts: { user: 2, account: 3 },
      existing: { users: 1 },
      needsWipeConfirm: false,
      alreadyRestored: false,
      staysSignedIn: true,
      warnings: [],
      planHash: HASH,
    },
  ],
};

describe('adminRoutes', () => {
  it('has unique ids', () => {
    const ids = adminRoutes.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('points every route at an existing anchor of its spec', () => {
    for (const route of adminRoutes) {
      const [file, anchor] = route.spec.split('#');
      expect(file, route.id).toBe('specs/api/admin.md');
      expect(anchors(file as string).has(anchor as string), route.spec).toBe(true);
    }
  });

  it('accepts a realistic answer for every route', () => {
    for (const route of adminRoutes) {
      const example = examples[route.id];
      expect(example, route.id).toBeDefined();
      const [status, body] = example as [number, unknown];
      const schema = (route.responses as Record<number, { safeParse(v: unknown): { success: boolean } }>)[
        status
      ];
      expect(schema, `${route.id} ${status}`).toBeDefined();
      expect(schema?.safeParse(body).success, route.id).toBe(true);
    }
  });

  it('only lets an admin through, per the spec', () => {
    for (const route of adminRoutes) {
      expect(route.auth, route.id).toBe('session');
      expect(route.responses[403], route.id).toBeDefined();
    }
  });

  it('describes a restore result line and the manifest', () => {
    expect(
      BackupRestoreResult.safeParse({
        ok: true,
        mode: 'replace',
        backupId: BACKUP_ID,
        rows: 42,
        counts: { user: 2 },
        alreadyRestored: false,
        signedOut: false,
      }).success,
    ).toBe(true);
    const manifest = {
      kind: 'plimail-backup',
      format: 1,
      backupId: BACKUP_ID,
      createdAt: '2026-12-04T10:00:00.000Z',
      app: { name: 'plimail', version: '0.4.0' },
      scope: 'setup',
      entities: { users: { file: 'data/users.jsonl', count: 2, sha256: HASH } },
      files: [],
      includesSecrets: false,
      secrets: {
        kdf: { alg: 'scrypt', salt: 'c2FsdHNhbHRzYWx0c2FsdA==', N: 131072, r: 8, p: 1 },
        aead: 'aes-256-gcm',
        file: 'secrets.jsonl.enc',
        count: 0,
        sha256: HASH,
        check: { iv: 'aXY=', ct: 'Y3Q=', tag: 'dGFn' },
        mac: 'bWFj',
      },
      excluded: ['sessions'],
    };
    expect(BackupManifest.safeParse(manifest).success).toBe(true);
    expect(BackupManifest.safeParse({ ...manifest, kind: 'unknown' }).success).toBe(false);
    expect(BackupManifest.safeParse({ ...manifest, secrets: null }).success).toBe(false);
  });

  it('lets a repeated paging key through, as the old backend read parseInt of its text', () => {
    for (const id of ['admin.listUsers', 'admin.getAuthEvents', 'admin.listInvites']) {
      const route = adminRoutes.find((r) => r.id === id) as { query: z.ZodType } | undefined;
      expect(route?.query.safeParse({ limit: ['1', '2'], offset: ['3', '4'] }).success, id).toBe(true);
      expect(route?.query.safeParse({ limit: '5' }).success, id).toBe(true);
    }
  });
});
