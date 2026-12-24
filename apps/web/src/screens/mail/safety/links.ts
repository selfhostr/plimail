// What a link in a mail really points at, read from its href and its text only: the body's DOM is never
// read for anything else, and nothing in it runs. The browser's URL parser gives the host as the network
// will see it (IDNA, punycode); this file turns it back into what a person reads, and says when the two
// can fool someone.

export type LinkReason =
  /** The text shows a domain, the link goes to another one. */
  | 'mismatch'
  /** The domain mixes alphabets, or uses letters that only look Latin. */
  | 'lookalike'
  /** Something before an `@` in the address (`https://bank.com@evil.test/`): the host is after it. */
  | 'userinfo'
  /** A bare IP address instead of a name. */
  | 'ip';

export type LinkInfo = {
  href: string;
  scheme: 'http' | 'https' | 'mailto';
  /** The host as the network sees it: lower case, punycode (`xn--…`) for international names. */
  host: string;
  /** The same host as a person reads it (punycode decoded). Equal to `host` for a plain ASCII name. */
  displayHost: string;
  /** The domain the text of the link shows, when it shows one. */
  shownHost: string | null;
  reasons: LinkReason[];
};

const OPENABLE = /^(https?|mailto):/i;

/** Null for a link the reader does not open (anchors, `javascript:`, `data:`, `file:`…). */
export function analyzeLink(href: string, text: string): LinkInfo | null {
  let url: URL;
  try {
    url = new URL(href.trim());
  } catch {
    return null;
  }
  if (!OPENABLE.test(url.protocol)) return null;
  const scheme = url.protocol.slice(0, -1).toLowerCase() as LinkInfo['scheme'];
  const host = scheme === 'mailto' ? mailtoHost(url) : url.hostname.toLowerCase();
  if (!host) return null;
  const displayHost = toUnicode(host);
  const reasons: LinkReason[] = [];
  const shown = shownDomain(text);
  if (shown && registrable(shown) !== registrable(host)) reasons.push('mismatch');
  if (isLookalike(displayHost)) reasons.push('lookalike');
  if (scheme !== 'mailto' && (url.username || url.password)) reasons.push('userinfo');
  if (isIp(host)) reasons.push('ip');
  return { href: url.href, scheme, host, displayHost, shownHost: shown ? toUnicode(shown) : null, reasons };
}

function mailtoHost(url: URL): string {
  let to = url.pathname.split(',')[0] ?? '';
  try {
    to = decodeURIComponent(to);
  } catch {
    // a stray `%`: read as it is written
  }
  to = to.trim();
  const at = to.lastIndexOf('@');
  return at < 0 ? '' : (toAscii(to.slice(at + 1)) ?? '');
}

/** The host a string would have as a URL, through the browser's own IDNA mapping. */
function toAscii(host: string): string | null {
  try {
    const h = new URL(`http://${host}/`).hostname.toLowerCase();
    return h || null;
  } catch {
    return null;
  }
}

// A domain written as the whole text of a link, with or without a scheme or a path, or an address.
const SHOWN_URL =
  /^(?:[a-z][a-z0-9+.-]*:\/\/)?(?:[^\s/@:]+(?::[^\s/@]*)?@)?((?:[\p{L}\p{N}-]+\.)+(?:[\p{L}]{2,}|xn--[a-z0-9-]+))\.?(?::\d+)?(?:[/?#]\S*)?$/iu;
const SHOWN_ADDRESS = /^(?:mailto:)?[^\s@]+@((?:[\p{L}\p{N}-]+\.)+[\p{L}]{2,})$/iu;

/** What draws nothing: format and joining characters, variation selectors, fillers, the blank Braille cell. */
const INVISIBLE = /[\p{Default_Ignorable_Code_Point}\p{Cf}\u2800]/gu;
/** An address written as one, scheme or `www.` first. */
const WRITTEN_URL = /^(?:https?:\/\/|www\.)/i;

const bare = (word: string) => word.replace(/^[<([{"'«]+|[>)\]}"'».,;:!]+$/g, '');

function domainIn(word: string): string | null {
  const m = SHOWN_ADDRESS.exec(word) ?? SHOWN_URL.exec(word);
  return m?.[1] ? toAscii(m[1]) : null;
}

/**
 * The domain the text of a link shows, in ASCII, or null when the text is words ("Cliquez ici"). Among other words
 * only an address written as one counts (`https://…`, `www.…`): a shop that writes its name `shop.ch` in a sentence
 * shows no address. A note in brackets or a sign beside a domain is not other words.
 */
export function shownDomain(text: string): string | null {
  // As the browser reads a host: full-width letters, one-dot leaders and the like are the plain ones.
  const seen = text.replace(INVISIBLE, '').normalize('NFKC').trim();
  const whole = bare(seen);
  if (whole && !/\s/.test(whole)) return domainIn(whole);
  const words = seen.split(/\s+/).map(bare);
  for (const word of words) {
    const domain = WRITTEN_URL.test(word) ? domainIn(word) : null;
    if (domain) return domain;
  }
  const alone = seen
    .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
    .split(/\s+/)
    .filter((w) => /[\p{L}\p{N}]/u.test(w));
  return alone.length === 1 ? domainIn(bare(alone[0] ?? '')) : null;
}

// Second-level labels under which a country code registers names (`example.co.uk`, `example.com.au`).
const SECOND_LEVEL = new Set([
  'co',
  'com',
  'net',
  'org',
  'gov',
  'edu',
  'ac',
  'or',
  'ne',
  'go',
  'gv',
  'ltd',
  'plc',
]);

/**
 * The name someone registered, near enough without the Public Suffix List: the last two labels, or three
 * under a country's `co.`, `com.`… A wrong guess here only shows a warning, or misses a subdomain match.
 */
export function registrable(host: string): string {
  if (isIp(host)) return host;
  const labels = host.replace(/\.$/, '').split('.');
  const tld = labels.at(-1) ?? '';
  const second = labels.at(-2) ?? '';
  const n = labels.length >= 3 && tld.length === 2 && SECOND_LEVEL.has(second) ? 3 : 2;
  return labels.slice(-n).join('.');
}

function isIp(host: string): boolean {
  return /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || host.startsWith('[');
}

// ── Look-alike letters ──────────────────────────────────────────────────────

const SCRIPTS = [
  /\p{Script=Latin}/u,
  /\p{Script=Cyrillic}/u,
  /\p{Script=Greek}/u,
  /\p{Script=Armenian}/u,
  /\p{Script=Cherokee}/u,
] as const;

/** Cyrillic, Greek and Armenian letters drawn like Latin ones, and Latin letters drawn like others. */
const CONFUSABLE = new Set([
  // Cyrillic
  ...'асеһіјӏорԛѕԝхуүԁёїь',
  // Greek
  ...'αεικνορυχϲϳ',
  // Armenian
  ...'օսոհզց',
  // Latin letters drawn like other Latin letters
  ...'ɑɡıȷɩʟɪᴏſ',
]);

/**
 * True when a label mixes alphabets (`pаypal` with a Cyrillic а), is written only in letters that look
 * Latin (`аррӏе`), or uses a Latin letter drawn like another (`ɡoogle`). A name in one other alphabet that
 * does not pretend to be Latin (`пример.рф`, `中文.com`) is not flagged.
 */
export function isLookalike(displayHost: string): boolean {
  for (const label of displayHost.split('.')) {
    if (!/[^\p{ASCII}]/u.test(label)) continue;
    const letters = [...label].filter((ch) => /\p{L}/u.test(ch));
    const scripts = SCRIPTS.filter((re) => letters.some((ch) => re.test(ch)));
    if (scripts.length > 1) return true;
    if (letters.some((ch) => /\p{Script=Latin}/u.test(ch) && CONFUSABLE.has(ch))) return true;
    const nonLatin = letters.length > 0 && letters.every((ch) => !/\p{Script=Latin}/u.test(ch));
    if (nonLatin && letters.every((ch) => CONFUSABLE.has(ch))) return true;
  }
  return false;
}

// ── Punycode (RFC 3492), decoding only ──────────────────────────────────────

const BASE = 36;
const T_MIN = 1;
const T_MAX = 26;

function adapt(delta: number, points: number, first: boolean): number {
  let d = first ? Math.floor(delta / 700) : delta >> 1;
  d += Math.floor(d / points);
  let k = 0;
  while (d > ((BASE - T_MIN) * T_MAX) >> 1) {
    d = Math.floor(d / (BASE - T_MIN));
    k += BASE;
  }
  return k + Math.floor(((BASE - T_MIN + 1) * d) / (d + 38));
}

function digit(code: number): number {
  if (code >= 48 && code <= 57) return code - 22;
  if (code >= 65 && code <= 90) return code - 65;
  if (code >= 97 && code <= 122) return code - 97;
  return -1;
}

/** One label without its `xn--`; null when it is not valid punycode. */
export function decodePunycode(input: string): string | null {
  const out: number[] = [];
  const basic = Math.max(input.lastIndexOf('-'), 0);
  for (let j = 0; j < basic; j++) {
    const c = input.charCodeAt(j);
    if (c >= 0x80) return null;
    out.push(c);
  }
  let n = 128;
  let bias = 72;
  let i = 0;
  for (let idx = basic > 0 ? basic + 1 : 0; idx < input.length; ) {
    const old = i;
    let w = 1;
    for (let k = BASE; ; k += BASE) {
      if (idx >= input.length) return null;
      const d = digit(input.charCodeAt(idx++));
      if (d < 0) return null;
      i += d * w;
      const t = k <= bias ? T_MIN : k >= bias + T_MAX ? T_MAX : k - bias;
      if (d < t) break;
      w *= BASE - t;
      if (i > 0x7fffffff || w > 0x7fffffff) return null;
    }
    const len = out.length + 1;
    bias = adapt(i - old, len, old === 0);
    n += Math.floor(i / len);
    i %= len;
    if (n > 0x10ffff) return null;
    out.splice(i, 0, n);
    i++;
  }
  return String.fromCodePoint(...out);
}

/** `xn--pple-43d.com` → `аpple.com`; a label that does not decode stays as it is. */
export function toUnicode(host: string): string {
  return host
    .split('.')
    .map((label) => (/^xn--/i.test(label) ? (decodePunycode(label.slice(4).toLowerCase()) ?? label) : label))
    .join('.');
}
