// The OpenPGP routes on an in-memory keyring: the user's key (passphrase "plimail-demo", for noe@gmail.test),
// Ann's public key, and the raw source of the four PGP mails of the "Exemples" folder (pgpKeys.ts).
import { route } from '@plimail/client';
import { HttpResponse, http, type RequestHandler } from 'msw';
import { id } from '../fixtures.ts';
import {
  ANN_FINGERPRINT,
  ANN_PUBLIC,
  OWN_FINGERPRINT,
  OWN_PRIVATE,
  OWN_PUBLIC,
  RAW_ENCRYPTED,
  RAW_SIGNED,
  RAW_TAMPERED,
  RAW_UNKNOWN,
} from '../pgpKeys.ts';
import { body, fail, mockRoute } from './route.ts';

type Own = {
  id: string;
  accountId: string | null;
  fingerprint: string;
  emails: string[];
  userIds: string[];
  algorithm: number | null;
  keyCreatedAt: string | null;
  createdAt: string;
  armoredPublic: string;
  armoredPrivate: string;
  protection: 'passphrase' | 'login';
  auto: boolean;
  stale: boolean;
};
type Ring = {
  id: string;
  email: string;
  fingerprint: string;
  armored: string;
  source: 'manual' | 'wkd' | 'autocrypt' | 'attachment';
  verified: boolean;
  firstSeen: string;
  lastSeen: string;
  auto: boolean;
};

const T = '2026-11-20T09:00:00.000Z';
const info = async (armored: string) => {
  const openpgp = await import('openpgp');
  const [key] = await openpgp.readKeys({ armoredKeys: armored });
  if (!key) throw new Error('no key');
  const userIds = key.getUserIDs();
  const emails = userIds.map((u) => /<([^>]+)>/.exec(u)?.[1]?.toLowerCase()).filter((e): e is string => !!e);
  return { key, fingerprint: key.getFingerprint().toLowerCase(), userIds, emails };
};

let own: Own[] = [];
let ring: Ring[] = [];
let n = 9000;
let ready: Promise<void> | null = null;

async function seed() {
  own = [
    {
      id: id(9001),
      accountId: id(3),
      fingerprint: OWN_FINGERPRINT.toLowerCase(),
      emails: ['noe@gmail.test'],
      userIds: ['Noé <noe@gmail.test>'],
      algorithm: 22,
      keyCreatedAt: T,
      createdAt: T,
      armoredPublic: OWN_PUBLIC,
      armoredPrivate: OWN_PRIVATE,
      protection: 'passphrase',
      auto: false,
      stale: false,
    },
  ];
  ring = [
    {
      id: id(9101),
      email: 'ann@example.org',
      fingerprint: ANN_FINGERPRINT.toLowerCase(),
      armored: ANN_PUBLIC,
      source: 'manual',
      verified: false,
      firstSeen: T,
      lastSeen: T,
      auto: false,
    },
  ];
}
const ensure = () => {
  ready ??= seed();
  return ready;
};

export function resetPgpMocks() {
  ready = null;
}

/** The password of the demo account, for the prompt that makes a key. */
export const ACCOUNT_PASSWORD = 'plimail-demo';

const RAW: Record<string, string> = {
  [id(7903)]: RAW_SIGNED,
  [id(7904)]: RAW_ENCRYPTED,
  [id(7905)]: RAW_UNKNOWN,
  [id(7906)]: RAW_TAMPERED,
};

/** The raw source of the PGP mails: first in the list, ahead of the generic `mail.getRawMessage` mock. */
export const pgpRawHandlers: RequestHandler[] = [
  http.get(`*${route('mail.getRawMessage').path}`, ({ params }) => {
    const raw = RAW[String(params.id)];
    if (raw === undefined) return undefined;
    return new HttpResponse(raw, { headers: { 'Content-Type': 'message/rfc822' } });
  }),
];

const r = (idOf: Parameters<typeof route>[0]) => route(idOf);

export const pgpHandlers: RequestHandler[] = [
  mockRoute(r('pgp.kdf'), () => ({ salt: 'q83vEjRWeJq83vEjRWeJqw==' })),
  mockRoute(r('pgp.verifyPassword'), async ({ request }) => {
    const b = await body<{ password: string }>(request);
    return { ok: b.password === ACCOUNT_PASSWORD, hasPassword: true };
  }),
  mockRoute(r('pgp.listKeys'), async () => {
    await ensure();
    return { keys: own };
  }),
  mockRoute(r('pgp.addKey'), async ({ request }) => {
    await ensure();
    const b = await body<{
      armoredPrivate: string;
      accountId?: string | null;
      protection?: 'passphrase' | 'login';
      auto?: boolean;
    }>(request);
    let parsed: Awaited<ReturnType<typeof info>>;
    try {
      parsed = await info(b.armoredPrivate);
    } catch {
      return fail(400, 'This is not a private key', { code: 'invalid_key' });
    }
    if (!parsed.key.isPrivate()) return fail(400, 'This is not a private key', { code: 'invalid_key' });
    if (own.some((k) => k.fingerprint === parsed.fingerprint))
      return fail(409, 'This key is already in your keys', { code: 'duplicate' });
    const row: Own = {
      id: id(++n),
      accountId: b.accountId ?? null,
      fingerprint: parsed.fingerprint,
      emails: parsed.emails,
      userIds: parsed.userIds,
      algorithm: 22,
      keyCreatedAt: new Date().toISOString(),
      createdAt: new Date().toISOString(),
      armoredPublic: parsed.key.toPublic().armor(),
      armoredPrivate: b.armoredPrivate,
      protection: b.protection ?? 'passphrase',
      auto: b.auto ?? false,
      stale: false,
    };
    own = [...own, row];
    return HttpResponse.json({ key: row }, { status: 201 });
  }),
  mockRoute(r('pgp.patchKey'), async ({ params, request }) => {
    await ensure();
    const b = await body<{ accountId?: string | null }>(request);
    const row = own.find((k) => k.id === params.id);
    if (!row) return fail(404, 'Not found');
    if (b.accountId !== undefined) row.accountId = b.accountId;
    return { ok: true };
  }),
  mockRoute(r('pgp.removeKey'), async ({ params }) => {
    await ensure();
    if (!own.some((k) => k.id === params.id)) return fail(404, 'Not found');
    own = own.filter((k) => k.id !== params.id);
    return { ok: true };
  }),
  mockRoute(r('pgp.listKeyring'), async () => {
    await ensure();
    return { keys: ring };
  }),
  mockRoute(r('pgp.addToKeyring'), async ({ request }) => {
    await ensure();
    const b = await body<{ armored: string }>(request);
    let parsed: Awaited<ReturnType<typeof info>>;
    try {
      parsed = await info(b.armored);
    } catch {
      return fail(400, 'This is not an OpenPGP public key', { code: 'invalid_key' });
    }
    if (parsed.key.isPrivate()) return fail(400, 'This is a private key', { code: 'private_key' });
    const added = parsed.emails.map((email): Ring => {
      const row: Ring = {
        id: id(++n),
        email,
        fingerprint: parsed.fingerprint,
        armored: parsed.key.armor(),
        source: 'manual',
        verified: false,
        firstSeen: new Date().toISOString(),
        lastSeen: new Date().toISOString(),
        auto: false,
      };
      ring = [...ring.filter((x) => !(x.email === email && x.fingerprint === row.fingerprint)), row];
      return row;
    });
    return HttpResponse.json({ added }, { status: 201 });
  }),
  mockRoute(r('pgp.setVerified'), async ({ params, request }) => {
    await ensure();
    const b = await body<{ verified: boolean }>(request);
    const rows = ring.filter((k) => k.fingerprint === params.fingerprint);
    if (!rows.length) return fail(404, 'Not found');
    for (const row of rows) row.verified = b.verified;
    return { ok: true };
  }),
  mockRoute(r('pgp.removeFromKeyring'), async ({ params }) => {
    await ensure();
    if (!ring.some((k) => k.fingerprint === params.fingerprint)) return fail(404, 'Not found');
    ring = ring.filter((k) => k.fingerprint !== params.fingerprint);
    return { ok: true };
  }),
  mockRoute(r('pgp.lookup'), async ({ request }) => {
    await ensure();
    const b = await body<{ emails: string[] }>(request);
    const results: Record<string, { source: 'own' | 'keyring' | null; keys: unknown[] }> = {};
    for (const email of b.emails) {
      const e = email.toLowerCase();
      const mine = own.find((k) => k.emails.includes(e));
      const theirs = ring.find((k) => k.email === e);
      const entry = mine
        ? {
            source: 'own' as const,
            keys: [
              { fingerprint: mine.fingerprint, armored: mine.armoredPublic, source: 'own', verified: true },
            ],
          }
        : theirs
          ? {
              source: 'keyring' as const,
              keys: [
                {
                  fingerprint: theirs.fingerprint,
                  armored: theirs.armored,
                  source: theirs.source,
                  verified: theirs.verified,
                },
              ],
            }
          : { source: null, keys: [] };
      results[email] = entry;
      results[e] = entry;
    }
    return { results };
  }),
];
