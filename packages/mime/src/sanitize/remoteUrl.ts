// Whether a URL the email frame would load reaches another host, decided the way the browser
// decides it: the WHATWG URL parser (Node's URL) reads it against the frame's base. So `\` counts
// as `/` in http(s) URLs, tabs and line breaks inside are dropped, C0 controls and spaces are
// trimmed, the scheme is case-insensitive, `//host` takes the page's scheme, and `http:host`
// (another scheme than the page's, no slashes) is still absolute.
import { asBrowserUrl } from './text.ts';

// A scheme as the URL parser reads one. Any scheme but http(s) never loads from another host.
const SCHEME = /^([a-z][a-z0-9+.-]*):/i;

// URL.parse answers null instead of throwing: hostile CSS can hold thousands of URLs that do not
// parse, and an exception each would cost far more than the parse.
const parse = (value: string, base: string): URL | null => URL.parse(value, base);

// The absolute http(s) URL that `value` loads when it does not depend on the page's own address,
// or null when it is local (relative, cid:, data:, …) or not a URL. The frame's base is unknown
// here, so the value is read against two hosts under each scheme: a URL that lands on the same
// host from both is absolute, one that follows the base is relative.
export function remoteUrl(value: string): string | null {
  const v = asBrowserUrl(value);
  const scheme = SCHEME.exec(v)?.[1]?.toLowerCase();
  if (scheme !== undefined && scheme !== 'http' && scheme !== 'https') return null;
  // No scheme and no slash of either kind: a relative path.
  if (scheme === undefined && !v.includes('/') && !v.includes('\\')) return null;
  for (const page of ['https', 'http']) {
    const a = parse(v, `${page}://a.invalid/`);
    const b = parse(v, `${page}://b.invalid/`);
    if (a && b && (a.protocol === 'https:' || a.protocol === 'http:') && a.host === b.host) return a.href;
  }
  return null;
}
