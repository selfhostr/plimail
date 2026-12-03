import { type Config, type Database, decrypt, encrypt, encryptionKeyring } from '@plimail/core';
import { describe, expect, it } from 'vitest';
import { engineKeyring } from './index.ts';
import { type AccountRow, createEngineStore } from './store.ts';

// During an ENCRYPTION_KEY rotation the account rows still hold IMAP passwords sealed with the previous
// key: the engine store must open them with the ring, and the API passes the engine its whole Config.
const OLD = 'c'.repeat(64);
const NEW = 'd'.repeat(64);
const silent = {
  debug() {},
  info() {},
  warn() {},
  error() {},
  fatal() {},
  trace() {},
  child: () => silent,
} as never;

const row: AccountRow = {
  id: 'acc',
  user_id: 'u1',
  email_address: 'me@example.com',
  protocol: 'imap',
  enabled: true,
  imap_host: 'imap.example.com',
  imap_port: 993,
  imap_tls: true,
  imap_skip_tls_verify: false,
  auth_user: null,
  auth_pass: encrypt('sealed-before-rotation', OLD) as string,
  oauth_provider: null,
  oauth_access_token: null,
  oauth_tenant_id: null,
  created_at: null,
  sync_interval: null,
};

/** Just enough of Kysely for `account()`: every builder call returns itself, the query yields `row`. */
function oneRowDb(): Database {
  const builder: object = new Proxy(
    {},
    {
      get: (_t, prop) =>
        prop === 'executeTakeFirst' ? async () => row : prop === 'then' ? undefined : () => builder,
    },
  );
  return builder as Database;
}

async function passOpenedWith(keys: Parameters<typeof createEngineStore>[1]) {
  const loaded = await createEngineStore(oneRowDb(), keys, silent).account('acc');
  return loaded?.creds.pass;
}

describe('engine store during a key rotation', () => {
  it('opens a password sealed with the previous key through the ring', async () => {
    expect(await passOpenedWith(encryptionKeyring({ encryptionKey: NEW, encryptionKeyPrevious: OLD }))).toBe(
      'sealed-before-rotation',
    );
  });

  it('does not open it with the new key alone', async () => {
    expect(await passOpenedWith(NEW)).toBeUndefined();
  });
});

describe('engineKeyring', () => {
  it('keeps ENCRYPTION_KEY_PREVIOUS when given the whole Config', async () => {
    const config: Config = {
      databaseUrl: 'postgres://x',
      sessionSecret: 's'.repeat(32),
      encryptionKey: NEW,
      encryptionKeyPrevious: OLD,
      port: 3000,
      logLevel: 'info',
      dbPoolMax: 10,
      dbStatementTimeoutMs: 30_000,
    };
    expect(engineKeyring(config)).toEqual({ current: NEW, previous: [OLD] });
    expect(await passOpenedWith(engineKeyring(config))).toBe('sealed-before-rotation');
  });

  it('still takes a bare key or an explicit keyring', () => {
    expect(engineKeyring({ encryptionKey: NEW })).toEqual({ current: NEW, previous: [] });
    const ring = { current: NEW, previous: [OLD] };
    expect(engineKeyring({ encryptionKey: ring })).toBe(ring);
  });

  it('encrypts with the current key only, in the enc:v1 format the old backend reads', () => {
    const sealed = encrypt(
      'fresh',
      engineKeyring({ encryptionKey: NEW, encryptionKeyPrevious: OLD }),
    ) as string;
    expect(sealed.startsWith('enc:v1:')).toBe(true);
    const quiet = { error() {} };
    expect(decrypt(sealed, NEW, quiet)).toBe('fresh');
    expect(decrypt(sealed, OLD, quiet)).toBeNull();
  });
});
