// Where a text or a voice goes, as the people it comes from are told: the host of a service of the internet, and never
// the name of a machine of the operator's own network, which is told to nobody here.
import { type HostResolver, validateHost, validateHostLiteral } from '../accounts/hosts.ts';

export type Where = { label: string; local: boolean };

/** Names that are only given inside a network, whatever they resolve to from here. */
const INSIDE =
  /\.(?:lan|home|homelab|corp|intern|intranet|private|priv|localdomain|domain|box|arpa|onion|ts\.net|beta\.tailscale\.net|nip\.io|sslip\.io)$/;
const RESOLVE_MS = 2_000;
const KEEP_MS = 10 * 60_000;
const KEEP_UNKNOWN_MS = 60_000;

/** `inside`: the operator's network. `unknown`: the name could not be looked up, so it is not given out either. */
export type Place = { host: string } | 'inside' | 'unknown';

/** What was found, by the resolver that found it (the instance's; the tests have theirs). */
const seen = new WeakMap<HostResolver, Map<string, { place: Promise<Place>; until: number }>>();

export async function placeOfAddress(baseUrl: string, resolve: HostResolver): Promise<Place> {
  let host: string;
  try {
    host = new URL(baseUrl).hostname
      .toLowerCase()
      .replace(/^\[|\]$/g, '')
      .replace(/\.+$/, '');
  } catch {
    return 'unknown';
  }
  if (!/[.:]/.test(host) || INSIDE.test(host) || validateHostLiteral(host) !== null) return 'inside';
  // An address, not a name: public, as just checked.
  if (host.includes(':') || /^[\d.]+$/.test(host)) return { host };
  const known = seen.get(resolve) ?? new Map<string, { place: Promise<Place>; until: number }>();
  seen.set(resolve, known);
  const kept = known.get(host);
  if (kept && kept.until > Date.now()) return kept.place;
  // Kept while it is looked up: those who ask meanwhile wait for the same answer. Only the addresses an
  // administrator saved come here: a handful.
  const entry = { place: lookedUp(host, resolve), until: Date.now() + KEEP_MS };
  known.set(host, entry);
  if ((await entry.place) === 'unknown') entry.until = Date.now() + KEEP_UNKNOWN_MS;
  return entry.place;
}

async function lookedUp(host: string, resolve: HostResolver): Promise<Place> {
  let found = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<'late'>((done) => {
    timer = setTimeout(() => done('late'), RESOLVE_MS);
  });
  const refused = await Promise.race([
    validateHost(host, async (h) => {
      const addresses = await resolve(h);
      found = addresses.length;
      return addresses;
    }),
    late,
  ]);
  clearTimeout(timer);
  if (refused === 'late' || (refused === null && found === 0)) return 'unknown';
  return refused === null ? { host } : 'inside';
}

/** The names of a protocol anyone can speak: the host says who gets the text, the name does not. */
const SPOKEN_BY_MANY = new Set(['openai-compatible', 'ollama']);

export async function whereOf(
  p: { id: string; label: string; local: boolean },
  baseUrl: string,
  resolve: HostResolver,
): Promise<Where> {
  if (p.local || !SPOKEN_BY_MANY.has(p.id)) return { label: p.label, local: p.local };
  const place = await placeOfAddress(baseUrl, resolve);
  return { label: typeof place === 'object' ? place.host : p.label, local: false };
}
