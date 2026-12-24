// Web Key Directory (draft-koch-openpgp-webkey-service): a domain publishes its users' public keys over
// HTTPS at a path derived from the address. Fetched here because the browser's CORS would stop it, through
// the pinned fetch that refuses private and reserved addresses on every connection, and by hand over each
// redirect so every hop is checked and stays on HTTPS.
import { createHash } from 'node:crypto';
import { domainToASCII } from 'node:url';
import { MAX_KEY_CHARS, type ParsedKey, parsePublicKeys } from './keys.ts';

const ZBASE32 = 'ybndrfg8ejkmcpqxot1uwisza345h769';

/** z-base-32, most significant bit first. */
export function zbase32(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += ZBASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += ZBASE32[(value << (5 - bits)) & 31];
  return out;
}

/** The local part is lower-cased (ASCII only, as the draft says) before it is hashed. */
export const wkdHash = (local: string): string =>
  zbase32(
    createHash('sha1')
      .update(
        local.replace(/[A-Z]/g, (c) => c.toLowerCase()),
        'utf8',
      )
      .digest(),
  );

const DOMAIN_RE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/;

/** The address split and checked: `null` for anything that is not an ordinary address on a public DNS name. */
export function parseWkdAddress(email: string): { local: string; domain: string } | null {
  if (email.length > 254) return null;
  const at = email.lastIndexOf('@');
  if (at < 1 || at === email.length - 1) return null;
  const local = email.slice(0, at);
  if (/[\s<>@"/\\]/.test(local) || local.length > 64) return null;
  const rawDomain = email
    .slice(at + 1)
    .trim()
    .toLowerCase();
  if (/[/\\:?#[\]@%\s]/.test(rawDomain)) return null;
  const domain = domainToASCII(rawDomain);
  if (!domain || !DOMAIN_RE.test(domain)) return null;
  return { local, domain };
}

/** The advanced method (an `openpgpkey.` subdomain) and the direct one, asked in that order. */
export function wkdUrls(email: string): { advanced: string; direct: string } | null {
  const parsed = parseWkdAddress(email);
  if (!parsed) return null;
  const { local, domain } = parsed;
  const hash = wkdHash(local);
  const l = encodeURIComponent(local);
  return {
    advanced: `https://openpgpkey.${domain}/.well-known/openpgpkey/${domain}/hu/${hash}?l=${l}`,
    direct: `https://${domain}/.well-known/openpgpkey/hu/${hash}?l=${l}`,
  };
}

export type PublicFetch = (url: string, init?: RequestInit) => Promise<Response>;

const TIMEOUT_MS = 6000;
const MAX_HOPS = 3;
const FOUND_TTL_MS = 60 * 60 * 1000;
const MISSING_TTL_MS = 15 * 60 * 1000;
const MAX_CACHE = 2000;

/** One URL: the key bytes, null when there is none there, a thrown error for anything else. */
async function fetchOne(fetchPublic: PublicFetch, start: string): Promise<Buffer | null> {
  let url = start;
  for (let hop = 0; hop <= MAX_HOPS; hop++) {
    if (!url.startsWith('https://')) throw new Error('WKD redirected away from HTTPS');
    let res: Response;
    try {
      res = await fetchPublic(url, {
        method: 'GET',
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: { Accept: 'application/octet-stream', 'User-Agent': 'Plimail-WKD/1.0' },
      });
    } catch (err) {
      const code =
        (err as { code?: string; cause?: { code?: string } })?.cause?.code ??
        (err as { code?: string })?.code;
      if (code === 'ENOTFOUND' || code === 'EAI_AGAIN' || code === 'ENODATA') return null;
      throw err;
    }
    const location = res.headers.get('location');
    if ([301, 302, 303, 307, 308].includes(res.status) && location) {
      url = new URL(location, url).href;
      continue;
    }
    if (res.status === 404 || res.status === 410) return null;
    if (!res.ok) throw new Error(`WKD answered ${res.status}`);
    const bytes = Buffer.from(await res.arrayBuffer());
    if (bytes.length > MAX_KEY_CHARS) throw new Error('WKD key too large');
    return bytes.length ? bytes : null;
  }
  throw new Error('WKD redirected too often');
}

export type WkdAnswer = { keys: ParsedKey[]; error?: boolean };

export function createWkd(fetchPublic: PublicFetch, now: () => number = Date.now) {
  const cache = new Map<string, { until: number; armored: string[] }>();
  const remember = (key: string, armored: string[], ttl: number) => {
    if (cache.size >= MAX_CACHE) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
    cache.set(key, { until: now() + ttl, armored });
  };

  // Cached per user: an answer at once must not tell a user that someone else here looked the address up.
  return async function lookup(userId: string, email: string): Promise<WkdAnswer | null> {
    const urls = wkdUrls(email);
    if (!urls) return null;
    const wanted = email.toLowerCase();
    const key = `${userId} ${wanted}`;
    const hit = cache.get(key);
    const only = (keys: ParsedKey[]) => keys.filter((k) => k.emails.includes(wanted));
    if (hit && hit.until > now()) {
      const keys = (await Promise.all(hit.armored.map((a) => parsePublicKeys(a)))).flat();
      return { keys: only(keys) };
    }
    let bytes: Buffer | null = null;
    let failure: unknown = null;
    let answered = false;
    for (const url of [urls.advanced, urls.direct]) {
      try {
        bytes = await fetchOne(fetchPublic, url);
        answered = true;
        if (bytes) break;
      } catch (err) {
        failure = err;
      }
    }
    if (!bytes) {
      // A failure on both is "could not ask", which is not remembered as a miss.
      if (!answered && failure) throw failure;
      remember(key, [], MISSING_TTL_MS);
      return { keys: [] };
    }
    // A directory answers with binary packets; armored for the keyring.
    const { readKeys } = await import('openpgp');
    let found: ParsedKey[];
    try {
      const keys = await readKeys({ binaryKeys: bytes });
      found = (await Promise.all(keys.map((k) => parsePublicKeys(k.armor())))).flat();
    } catch {
      remember(key, [], MISSING_TTL_MS);
      return { keys: [], error: true };
    }
    const matching = only(found);
    remember(
      key,
      matching.map((k) => k.armored),
      matching.length ? FOUND_TTL_MS : MISSING_TTL_MS,
    );
    return { keys: matching };
  };
}
