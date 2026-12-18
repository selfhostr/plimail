import { isIP } from 'node:net';

/**
 * A bare origin an instance may be sent back to, canonical (`new URL(...).origin`), or null: `https:` with a
 * DNS name (a dot, no IP literal, no `localhost`), or `http:` on localhost / 127.0.0.1 when `allowLocal`.
 * No credentials, path, query or fragment: the string must be the origin and nothing else.
 */
export function parseOrigin(raw: unknown, allowLocal: boolean): string | null {
  if (typeof raw !== 'string' || raw.length > 300 || /[\s\\]/.test(raw)) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/') return null;
  if (raw !== url.origin && raw !== `${url.origin}/`) return null;
  const host = url.hostname;
  if (host.length > 253) return null;
  if (url.protocol === 'http:') {
    return allowLocal && (host === 'localhost' || host === '127.0.0.1') ? url.origin : null;
  }
  if (url.protocol !== 'https:') return null;
  if (isIP(host) !== 0 || host.startsWith('[') || host === 'localhost' || !host.includes('.')) return null;
  if (host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) return null;
  return url.origin;
}

/** `https://example.org` exact, or `https://*.example.org` for any subdomain (not the apex). */
export function originMatches(origin: string, pattern: string): boolean {
  if (!pattern.includes('*')) return origin === pattern;
  const m = /^(https?:\/\/)\*\.(.+)$/.exec(pattern);
  if (!m) return false;
  const [, scheme = '', suffix = ''] = m;
  return (
    origin.startsWith(scheme) &&
    origin.endsWith(`.${suffix}`) &&
    origin.length > scheme.length + suffix.length + 1
  );
}
