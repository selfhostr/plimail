// Who a message says it is from, against what the API knows: the authentication results the server trusts,
// the user's contacts and accounts. Nothing here reads the body.
import { personalProviders } from '../format.ts';
import { registrable } from './links.ts';
import type { AuthVerdict, MessageAuthentication } from './routes.ts';

export type AuthSummary =
  /** DMARC passed: the From domain is the one that sent it. */
  | 'pass'
  /** DMARC failed (and no trusted relay vouches for it), or SPF and DKIM both failed without DMARC. */
  | 'fail'
  /** DMARC failed but ARC passed: a list or forwarder changed it on the way, and says so. */
  | 'relayed'
  /** Nothing conclusive. */
  | 'unverified';

const FAILED: ReadonlySet<AuthVerdict> = new Set(['fail', 'softfail', 'permerror']);

/** Null when the API sent no results it trusts: then nothing is shown, rather than a guess. */
export function authSummary(auth: MessageAuthentication | null | undefined): AuthSummary | null {
  if (!auth) return null;
  if (auth.dmarc === 'pass') return 'pass';
  if (auth.dmarc === 'fail') return auth.arc === 'pass' ? 'relayed' : 'fail';
  if (auth.dkim && auth.spf && FAILED.has(auth.dkim) && FAILED.has(auth.spf)) return 'fail';
  return 'unverified';
}

function domainOf(email: string | null | undefined): string | null {
  const at = email?.lastIndexOf('@') ?? -1;
  return email && at > 0
    ? email
        .slice(at + 1)
        .trim()
        .toLowerCase()
    : null;
}

/**
 * The domains the user writes from: those of their accounts and aliases, a mail provider's (gmail.com,
 * outlook.com…) left out, since everyone else on it is not the user's organization.
 */
export function ownDomains(ownAddresses: Iterable<string>): Set<string> {
  const out = new Set<string>();
  for (const address of ownAddresses) {
    const domain = domainOf(address);
    if (domain && !personalProviders.has(domain)) out.add(registrable(domain));
  }
  return out;
}

/**
 * From outside the user's own domains, as kMail's "Externe": the sender's domain is none of the domains of
 * their accounts and aliases. Never said when every account is on a mail provider: a tag on every mail says
 * nothing.
 */
export function isExternal(fromEmail: string | null | undefined, domains: ReadonlySet<string>): boolean {
  const from = domainOf(fromEmail);
  if (!from || domains.size === 0) return false;
  return !domains.has(registrable(from));
}

// ── Display names ───────────────────────────────────────────────────────────

/** Cyrillic and Greek letters drawn like Latin ones, as Latin, so that `Аnn Lee` and `Ann Lee` compare equal. */
const AS_LATIN: Record<string, string> = {
  а: 'a',
  в: 'b',
  с: 'c',
  е: 'e',
  ё: 'e',
  һ: 'h',
  і: 'i',
  ї: 'i',
  ј: 'j',
  к: 'k',
  ӏ: 'l',
  м: 'm',
  н: 'h',
  о: 'o',
  р: 'p',
  ԛ: 'q',
  ѕ: 's',
  т: 't',
  ԝ: 'w',
  х: 'x',
  у: 'y',
  ү: 'y',
  ԁ: 'd',
  α: 'a',
  ε: 'e',
  ι: 'i',
  κ: 'k',
  ν: 'v',
  ο: 'o',
  ρ: 'p',
  τ: 't',
  υ: 'u',
  χ: 'x',
  ı: 'i',
  ɡ: 'g',
  ɑ: 'a',
  '0': 'o',
};

/** A name reduced to what a reader tells apart: case, accents, punctuation, look-alike letters dropped. */
export function nameKey(name: string): string {
  return [...name.normalize('NFKD').toLowerCase()]
    .map((ch) => AS_LATIN[ch] ?? ch)
    .join('')
    .replace(/\p{M}/gu, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** The word of a name to ask the contacts search with: its longest, in Latin letters. */
export function searchWord(name: string): string | null {
  const words = [...name]
    .map((ch) => AS_LATIN[ch.toLowerCase()] ?? ch)
    .join('')
    .split(/[^\p{L}\p{N}'-]+/u)
    .filter((w) => w.length >= 2);
  return words.sort((a, b) => b.length - a.length)[0] ?? null;
}

export type KnownPerson = { name: string; emails: string[] };

export type Impersonation =
  /** The display name holds an address that is not the one it came from (`"paypal@paypal.com" <x@evil>`). */
  | { kind: 'addressInName'; shown: string }
  /** A contact's name, from an address that is not one of theirs. */
  | { kind: 'contact'; name: string; emails: string[] }
  /** The user's own name, from an address that is not one of theirs. */
  | { kind: 'self'; name: string };

const ADDRESS = /[^\s<>()"',;:]+@[^\s<>()"',;:]+\.[^\s<>()"',;:]{2,}/u;

/**
 * The first way the sender's display name pretends to be someone it is not, or null. A one-word name
 * ("Ann", "Support") is too common to mean a particular person: only names of two words or more compare.
 */
export function impersonation(
  fromName: string | null | undefined,
  fromEmail: string | null | undefined,
  contacts: readonly KnownPerson[],
  self: { names: readonly string[]; addresses: ReadonlySet<string> },
): Impersonation | null {
  const name = fromName?.trim();
  const email = fromEmail?.trim().toLowerCase();
  if (!name || !email) return null;
  const inName = ADDRESS.exec(name)?.[0];
  if (inName && inName.toLowerCase() !== email) return { kind: 'addressInName', shown: inName };
  const key = nameKey(name);
  if (key.split(' ').length < 2) return null;
  const own = self.names.find((n) => nameKey(n) === key);
  if (own && !self.addresses.has(email)) return { kind: 'self', name: own };
  const namesakes = contacts
    .filter((c) => nameKey(c.name) === key)
    .map((c) => ({ name: c.name, emails: c.emails.map((e) => e.trim().toLowerCase()).filter(Boolean) }))
    .filter((c) => c.emails.length > 0);
  if (namesakes.length === 0 || namesakes.some((c) => c.emails.includes(email))) return null;
  const first = namesakes[0] as KnownPerson;
  return { kind: 'contact', name: first.name, emails: [...new Set(namesakes.flatMap((c) => c.emails))] };
}
