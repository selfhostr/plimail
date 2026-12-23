// Which addresses of a message the server may read for a preview (specs/api/chat.md#link-previews). Reading a page
// is a GET, and some addresses do something on a GET: a sign-in link, a password reset or an invitation is used up
// by whoever opens it first. An address that looks like one of those is never read, on the first request nor on a
// redirect. The rule prefers a missing preview to a link used up.
import { isIP } from 'node:net';

/** Words that start a path segment, a query name or a host label of an address that acts for its holder. */
const ACTING = [
  // en
  ...[
    'token',
    'passw',
    'reset',
    'verif',
    'invit',
    'unsubscri',
    'optout',
    'login',
    'logon',
    'logout',
    'signin',
  ],
  ...[
    'signup',
    'signout',
    'magiclink',
    'confirm',
    'activat',
    'oauth',
    'credential',
    'secret',
    'recover',
    'onetime',
  ],
  // fr, de, it
  ...['reinitial', 'desabonn', 'desinscri', 'connexion', 'passwort', 'kennwort', 'zurucksetz'],
  ...[
    'zuruecksetz',
    'bestatig',
    'bestaetig',
    'abmeld',
    'anmeld',
    'einlad',
    'conferma',
    'disiscri',
    'reimposta',
  ],
];
/** The same, as whole words only: too many ordinary words start with them. */
const ACTING_WORDS = new Set(['auth', 'sso', 'saml', 'otp', 'jwt', 'join', 'accept', 'approve', 'callback']);
/** Whole names of query parameters that carry a secret or the person the link was sent to. */
const SECRET_NAMES = new Set([
  ...[
    'key',
    'apikey',
    'code',
    'sig',
    'signature',
    'hash',
    'session',
    'sid',
    'ticket',
    'pwd',
    'pass',
    'nonce',
  ],
  ...['access', 'email', 'mail'],
]);
const ACTING_HOSTS = new Set(['login', 'auth', 'sso', 'signin', 'accounts']);
/** Parameters that only follow the reader around: dropped before the address is checked and read. */
const TRACKING = /^(?:utm_\w+|fbclid|gclid|dclid|msclkid|igsh|igshid|mc_[ce]id|si|ref_src|ref_url)$/i;
/** `/commit/<sha>` and the like name a public revision, not a secret. */
const REVISION = new Set(['commit', 'commits', 'blob', 'tree', 'raw', 'compare', 'blame']);
/** Sites whose pages everyone shares have long mixed ids in their path: public ones. */
const PUBLIC_ID_HOSTS = new Set(['open.spotify.com']);
/** A segment of more words than this is the title of an article (`how-to-reset-your-home-router`), not an action. */
const ACTION_WORDS_MAX = 4;

const wordsOf = (text: string) =>
  text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);

function acts(words: readonly string[]): boolean {
  return words.some((w, i) => {
    const pair = w + (words[i + 1] ?? '');
    return ACTING_WORDS.has(w) || ACTING.some((a) => w.startsWith(a) || pair.startsWith(a));
  });
}

/** A value nobody typed: a UUID, a long hexadecimal string, or a long run mixing letters and digits. */
function opaque(value: string): boolean {
  if (/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/i.test(value) || /[0-9a-f]{32}/i.test(value)) return true;
  return value.split(/[^A-Za-z0-9]+/).some((p) => p.length >= 16 && /\d/.test(p) && /[A-Za-z]/.test(p));
}

function decoded(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/** True when the address looks like one that carries a secret or acts when it is opened. */
export function looksSecret(url: URL): boolean {
  if (ACTING_HOSTS.has(url.hostname.split('.')[0] ?? '')) return true;
  const segments = url.pathname.split('/').filter(Boolean).map(decoded);
  for (const [i, segment] of segments.entries()) {
    const words = wordsOf(segment);
    if (words.length <= ACTION_WORDS_MAX && acts(words)) return true;
    if (words.join('').includes('motdepasse')) return true;
    const publicId = PUBLIC_ID_HOSTS.has(url.hostname) || REVISION.has(segments[i - 1] ?? '');
    if (opaque(segment) && !publicId) return true;
  }
  for (const [name, value] of url.searchParams) {
    if (TRACKING.test(name)) continue;
    const words = wordsOf(name);
    if (acts(words) || words.some((w) => SECRET_NAMES.has(w)) || opaque(value)) return true;
  }
  return false;
}

/**
 * http or https on its own ports, a host name (never an IP address, whatever it is), no user or password, and not
 * this instance. The guard (mail/outbound.ts) still checks every address the name resolves to.
 */
export function isPublicWebAddress(url: URL, ownHosts: ReadonlySet<string>): boolean {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  if (url.username || url.password) return false;
  if (url.port !== '' && url.port !== '80' && url.port !== '443') return false;
  const host = url.hostname.replace(/\.$/, '');
  if (!host.includes('.') || host.startsWith('[') || isIP(host)) return false;
  return !ownHosts.has(host);
}

/** The address to read: no fragment, no tracking parameter. */
export function withoutTracking(url: URL): URL {
  const out = new URL(url);
  out.hash = '';
  for (const name of [...out.searchParams.keys()]) if (TRACKING.test(name)) out.searchParams.delete(name);
  return out;
}
