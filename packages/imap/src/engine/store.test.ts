import { encrypt } from '@plimail/core';
import { describe, expect, it } from 'vitest';
import { type AccountRow, credentialsFromRow } from './store.ts';

const KEY = 'a'.repeat(64);
const row = (over: Partial<AccountRow> = {}): AccountRow => ({
  id: 'acc',
  user_id: 'u',
  email_address: 'me@example.com',
  protocol: 'imap',
  enabled: true,
  imap_host: 'imap.example.com',
  imap_port: 993,
  imap_tls: true,
  imap_skip_tls_verify: false,
  auth_user: null,
  auth_pass: encrypt('secret', KEY) as string,
  oauth_provider: null,
  oauth_access_token: null,
  oauth_tenant_id: null,
  created_at: null,
  sync_interval: 30,
  ...over,
});

describe('credentialsFromRow', () => {
  const errors: string[] = [];
  const log = { error: (_o: object, msg: string) => void errors.push(msg) };

  it('decrypts the password and falls back to the address as login', () => {
    expect(credentialsFromRow(row(), KEY, log)).toMatchObject({
      host: 'imap.example.com',
      port: 993,
      secure: true,
      user: 'me@example.com',
      pass: 'secret',
      syncIntervalMs: 30_000,
    });
  });

  it('gives nothing for a disabled, non-IMAP or host-less account', () => {
    expect(credentialsFromRow(row({ enabled: false }), KEY, log)).toBeNull();
    expect(credentialsFromRow(row({ protocol: 'jmap' }), KEY, log)).toBeNull();
    expect(credentialsFromRow(row({ imap_host: null }), KEY, log)).toBeNull();
  });

  it('leaves out a password that does not decrypt, and says so', () => {
    errors.length = 0;
    const creds = credentialsFromRow(row(), 'b'.repeat(64), log);
    expect(creds?.pass).toBeUndefined();
    expect(errors).toEqual(['decrypt failed']);
  });

  it('carries the OAuth token only for a known provider', () => {
    const token = encrypt('tok', KEY) as string;
    expect(
      credentialsFromRow(row({ oauth_provider: 'google', oauth_access_token: token }), KEY, log),
    ).toMatchObject({ oauthProvider: 'google', accessToken: 'tok' });
    expect(
      credentialsFromRow(row({ oauth_provider: 'other', oauth_access_token: token }), KEY, log)?.accessToken,
    ).toBeUndefined();
  });
});

describe('credentialsFromRow with a keyring', () => {
  const OLD = 'c'.repeat(64);
  const NEW = 'd'.repeat(64);
  const log = { error: () => {} };

  it('decrypts a secret sealed with a previous key', () => {
    const sealed = encrypt('old-secret', OLD) as string;
    const creds = credentialsFromRow(row({ auth_pass: sealed }), { current: NEW, previous: [OLD] }, log);
    expect(creds?.pass).toBe('old-secret');
  });

  it('seals new values with the current key, which then decrypts alone', () => {
    const sealed = encrypt('fresh', { current: NEW, previous: [OLD] }) as string;
    expect(credentialsFromRow(row({ auth_pass: sealed }), NEW, log)?.pass).toBe('fresh');
    expect(credentialsFromRow(row({ auth_pass: sealed }), OLD, log)?.pass).toBeUndefined();
  });
});
