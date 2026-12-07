import { readAutocrypt } from '@plimail/mime';
import { buildMessage, renderRaw, validateSendInput } from '@plimail/smtp';
import { generateKey, readKey, revokeKey } from 'openpgp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { renderPgpMime } from '../send/pgpMime.ts';
import { addAutocrypt, type SendServices } from '../send/sending.ts';
import { createTestDb, type TestDb } from '../testing/db.ts';
import {
  autocryptHeaderFor,
  autocryptHeaderValue,
  MAX_AUTOCRYPT_SEND_BYTES,
  minimalAutocryptKey,
} from './autocrypt.ts';
import { PgpKeyStore } from './store.ts';

const ANN = 'ann@example.org';

const keyFor = (userIDs: Array<{ name?: string; email?: string }>, passphrase = 'secret') =>
  generateKey({ type: 'ecc', curve: 'curve25519Legacy', userIDs, passphrase, format: 'armored' });

/** A raw message carrying `value` as its Autocrypt header, read back by the mail engine's own parser. */
const readBack = (value: string, from = ANN) =>
  readAutocrypt(
    Buffer.from(
      `From: Ann <${from}>\r\nDate: Thu, 3 Dec 2026 10:00:00 +0000\r\nAutocrypt: ${value}\r\n\r\nhi\r\n`,
    ),
  );

describe('minimalAutocryptKey', () => {
  it('round-trips through the Autocrypt reader: same key, only the sending address', async () => {
    const k = await keyFor([
      { name: 'Ann', email: ANN },
      { name: 'Ann at work', email: 'ann@work.example' },
    ]);
    const bytes = await minimalAutocryptKey(k.publicKey, ANN);
    expect(bytes).not.toBeNull();
    const value = autocryptHeaderValue(ANN, bytes as Uint8Array, false);
    const got = readBack(value);
    expect(got.ok).toBe(true);
    if (!got.ok) return;
    const original = await readKey({ armoredKey: k.publicKey });
    expect(got.fingerprint.toLowerCase()).toBe(original.getFingerprint().toLowerCase());
    expect(got.preferEncrypt).toBeNull();
    const sent = await readKey({ armoredKey: got.armored });
    expect(sent.getUserIDs()).toEqual(['Ann <ann@example.org>']);
    expect(sent.subkeys).toHaveLength(1);
    expect(await sent.getEncryptionKey()).toBeTruthy();
  });

  it('says prefer-encrypt=mutual only when asked, and folds within 78 characters', async () => {
    const k = await keyFor([{ email: ANN }]);
    const bytes = (await minimalAutocryptKey(k.publicKey, ANN)) as Uint8Array;
    const value = autocryptHeaderValue(ANN, bytes, true);
    const got = readBack(value);
    expect(got.ok && got.preferEncrypt).toBe('mutual');
    const lines = `Autocrypt: ${value}`.split('\r\n');
    expect(lines.length).toBeGreaterThan(2);
    for (const line of lines) expect(line.length).toBeLessThanOrEqual(78);
    for (const line of lines.slice(1)) expect(line.startsWith(' ')).toBe(true);
    expect(value.split(';').at(-1)?.trim().startsWith('keydata=')).toBe(true);
  });

  it('never carries secret material: a private key is refused, the output is a public key only', async () => {
    const k = await keyFor([{ email: ANN }]);
    expect(await minimalAutocryptKey(k.privateKey, ANN)).toBeNull();
    const unprotected = await generateKey({
      type: 'ecc',
      curve: 'curve25519Legacy',
      userIDs: [{ email: ANN }],
      format: 'armored',
    });
    expect(await minimalAutocryptKey(unprotected.privateKey, ANN)).toBeNull();
    const bytes = (await minimalAutocryptKey(unprotected.publicKey, ANN)) as Uint8Array;
    const back = await readKey({ binaryKey: bytes });
    expect(back.isPrivate()).toBe(false);
    // Tags 5 and 7 are the secret key packets.
    const tags = back.toPacketList().map((p) => (p.constructor as unknown as { tag: number }).tag);
    expect(tags.filter((t) => t === 5 || t === 7)).toEqual([]);
    expect(new Set(tags)).toEqual(new Set([6, 13, 2, 14]));
  });

  it('keeps the direct-key self-signature of a v6 key, named by its fingerprint', async () => {
    const k = await generateKey({
      type: 'curve25519',
      userIDs: [{ email: ANN }],
      format: 'armored',
      config: { v6Keys: true },
    });
    const bytes = await minimalAutocryptKey(k.publicKey, ANN);
    expect(bytes).not.toBeNull();
    const back = await readKey({ binaryKey: bytes as Uint8Array });
    expect(back.keyPacket.version).toBe(6);
    const direct = (back as unknown as { directSignatures: unknown[] }).directSignatures;
    expect(direct.length).toBeGreaterThan(0);
    expect(await back.getEncryptionKey()).toBeTruthy();
  });

  it('gives nothing for another address, a revoked key or an expired one', async () => {
    const k = await keyFor([{ email: ANN }]);
    expect(await minimalAutocryptKey(k.publicKey, 'bob@example.org')).toBeNull();
    const revoked = await revokeKey({
      key: await readKey({ armoredKey: k.publicKey }),
      revocationCertificate: k.revocationCertificate,
      format: 'armored',
    });
    expect(await minimalAutocryptKey(revoked.publicKey, ANN)).toBeNull();
    const expiring = await generateKey({
      type: 'ecc',
      curve: 'curve25519Legacy',
      userIDs: [{ email: ANN }],
      keyExpirationTime: 60,
      format: 'armored',
    });
    expect(await minimalAutocryptKey(expiring.publicKey, ANN, new Date(Date.now() + 3_600_000))).toBeNull();
    expect(await minimalAutocryptKey('not a key', ANN)).toBeNull();
  });

  it('refuses an address that could break out of the header', () => {
    for (const bad of ['a@b.org\r\nBcc: x@y.org', 'a;b@c.org', 'a b@c.org', 'nobody']) {
      expect(() => autocryptHeaderValue(bad, new Uint8Array([1]), false)).toThrow();
    }
  });
});

// ── With the stored keys ──

let t: TestDb;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t?.close();
});

async function userWithKey(armoredPrivate: string, opts: { auto?: boolean } = {}) {
  const { rows } = await t.pool.query(
    'INSERT INTO users (username, password_hash) VALUES ($1, $2) RETURNING id',
    [`ann-${Math.random().toString(36).slice(2)}`, 'x'],
  );
  const userId = rows[0].id as string;
  const key = await new PgpKeyStore(t.db).addOwn(userId, {
    armoredPrivate,
    accountId: null,
    protection: opts.auto ? 'login' : 'passphrase',
    ...(opts.auto ? { auto: true } : {}),
  });
  return { userId, key };
}

describe('autocryptHeaderFor', () => {
  it('announces the key of the exact From address, and nothing for another one', async () => {
    const k = await keyFor([{ email: ANN }]);
    const { userId } = await userWithKey(k.privateKey);
    const value = await autocryptHeaderFor(t.db, userId, 'Ann@Example.org', {});
    expect(value && readBack(value).ok).toBe(true);
    expect(value).not.toContain('prefer-encrypt');
    expect(await autocryptHeaderFor(t.db, userId, 'other@example.org', {})).toBeNull();
    expect(await autocryptHeaderFor(t.db, userId, ANN, { pgpAutoEncrypt: true })).toContain(
      'prefer-encrypt=mutual',
    );
  });

  it('leaves the header out with automatic keys off, for a stale key, and for another user', async () => {
    const k = await keyFor([{ email: ANN }]);
    const { userId, key } = await userWithKey(k.privateKey, { auto: true });
    expect(await autocryptHeaderFor(t.db, userId, ANN, {})).not.toBeNull();
    expect(await autocryptHeaderFor(t.db, userId, ANN, { pgpAutoKeys: false })).toBeNull();
    const other = await userWithKey((await keyFor([{ email: 'zed@example.org' }])).privateKey);
    expect(await autocryptHeaderFor(t.db, other.userId, ANN, {})).toBeNull();
    await new PgpKeyStore(t.db).setStale(userId, key.id, true);
    expect(await autocryptHeaderFor(t.db, userId, ANN, {})).toBeNull();
  });

  it('prefers a key the user imported over one Plimail generated', async () => {
    const generated = await keyFor([{ email: ANN }]);
    const { userId } = await userWithKey(generated.privateKey, { auto: true });
    const imported = await keyFor([{ email: ANN }]);
    await new PgpKeyStore(t.db).addOwn(userId, {
      armoredPrivate: imported.privateKey,
      accountId: null,
      protection: 'passphrase',
    });
    const got = readBack((await autocryptHeaderFor(t.db, userId, ANN, {})) as string);
    const want = await readKey({ armoredKey: imported.publicKey });
    expect(got.ok && got.fingerprint.toLowerCase()).toBe(want.getFingerprint().toLowerCase());
  });

  it('skips a key larger than the limit', async () => {
    const k = await generateKey({
      type: 'rsa',
      rsaBits: 2048,
      userIDs: [{ name: 'Ann', email: ANN }],
      passphrase: 'p',
      format: 'armored',
    });
    const { userId } = await userWithKey(k.privateKey);
    const size = ((await minimalAutocryptKey(k.publicKey, ANN)) as Uint8Array).length;
    expect(size).toBeLessThan(MAX_AUTOCRYPT_SEND_BYTES);
    expect(await autocryptHeaderFor(t.db, userId, ANN, {}, { maxBytes: size })).not.toBeNull();
    expect(await autocryptHeaderFor(t.db, userId, ANN, {}, { maxBytes: size - 1 })).toBeNull();
  });
});

describe('on a sent message', () => {
  const svcFor = (prefs: Record<string, unknown> = {}) =>
    ({ db: t.db, store: { preferences: async () => prefs }, deliver: {} }) as unknown as SendServices;
  const html = { toText: (s: string) => s, sanitizeCompose: (s: string) => s };
  const input = validateSendInput({ accountId: 'a', to: ['bob@example.org'], subject: 'Hi', body: 'Hello' });
  const identity = (fromEmail: string) => ({
    fromName: 'Ann',
    fromEmail,
    replyTo: null,
    signature: null,
    plaintextEmail: true,
  });

  it('carries the header when the From address has a key, readable by the parser, and none otherwise', async () => {
    const k = await keyFor([{ email: ANN }]);
    const { userId } = await userWithKey(k.privateKey);
    const built = buildMessage(input, identity(ANN), html as never);
    await addAutocrypt(svcFor(), userId, built);
    const raw = await renderRaw(built.mail);
    expect(readAutocrypt(raw).ok).toBe(true);
    expect(raw.toString('latin1')).not.toMatch(/PRIVATE KEY/);

    const plain = buildMessage(input, identity('ann@other.example'), html as never);
    await addAutocrypt(svcFor(), userId, plain);
    expect(readAutocrypt(await renderRaw(plain.mail))).toEqual({ ok: false, reason: 'noHeader' });
  });

  it('still sends, without the header, when the preferences cannot be read', async () => {
    const k = await keyFor([{ email: ANN }]);
    const { userId } = await userWithKey(k.privateKey);
    const failing = {
      db: t.db,
      store: { preferences: () => Promise.reject(new Error('db down')) },
      deliver: {},
    } as unknown as SendServices;
    const built = buildMessage(input, identity(ANN), html as never);
    await expect(addAutocrypt(failing, userId, built)).resolves.toBeUndefined();
    expect(readAutocrypt(await renderRaw(built.mail))).toEqual({ ok: false, reason: 'noHeader' });
  });

  it('still sends, without the header, when the preferences or the key lookup throw outright', async () => {
    const k = await keyFor([{ email: ANN }]);
    const { userId } = await userWithKey(k.privateKey);
    const throwing = {
      db: {
        selectFrom: () => {
          throw new Error('pool gone');
        },
      },
      store: {
        preferences: () => {
          throw new Error('not a promise');
        },
      },
      deliver: {},
    } as unknown as SendServices;
    const built = buildMessage(input, identity(ANN), html as never);
    await expect(addAutocrypt(throwing, userId, built)).resolves.toBeUndefined();
    const brokenDb = { ...svcFor(), db: throwing.db } as unknown as SendServices;
    await expect(addAutocrypt(brokenDb, userId, built)).resolves.toBeUndefined();
    expect(readAutocrypt(await renderRaw(built.mail))).toEqual({ ok: false, reason: 'noHeader' });
  });

  it('keeps the header in the outer headers of an encrypted message', async () => {
    const k = await keyFor([{ email: ANN }]);
    const { userId } = await userWithKey(k.privateKey);
    const built = buildMessage(input, identity(ANN), html as never);
    await addAutocrypt(svcFor(), userId, built);
    const raw = await renderPgpMime(built.mail, {
      kind: 'encrypted',
      armored: '-----BEGIN PGP MESSAGE-----\n\nx\n-----END PGP MESSAGE-----',
    });
    expect(readAutocrypt(raw).ok).toBe(true);
  });
});
