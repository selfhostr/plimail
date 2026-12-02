import { addShape, canonical, diffJson, diffShapes, mapStrings, type Shape } from './json.ts';
import type { RouteMatcher } from './routes.ts';
import type { Difference, Entry, Frame, Json, Source } from './types.ts';

export type PairLabel = { source: Source; key: string; routeId?: string; case?: string };

/**
 * The differences between two answers to the same request. A status difference is reported alone:
 * an error body against a data body would only add noise. Otherwise the content type, the response
 * body, the request body and the query values (the frontend builds them from earlier answers).
 */
export function diffPair(label: PairLabel, a: Entry, b: Entry, matcher?: RouteMatcher): Difference[] {
  const out: Difference[] = [];
  const push = (f: Omit<Difference, 'source' | 'key'>) => out.push({ ...label, ...f });
  if (a.status !== b.status) {
    push({ path: 'status', kind: 'status', legacy: a.status, new: b.status });
    return out;
  }
  if ((a.responseType ?? '') !== (b.responseType ?? ''))
    push({ path: 'content-type', kind: 'content-type', legacy: a.responseType, new: b.responseType });
  const [ra, rb] =
    typeof a.responseBody === 'string' && typeof b.responseBody === 'string'
      ? [multistatusAsSet(a.responseBody), multistatusAsSet(b.responseBody)]
      : [a.responseBody, b.responseBody];
  for (const f of diffJson(ra, rb, 'response')) push(f);
  for (const f of diffJson(a.requestBody, b.requestBody, 'request')) push(f);
  if (matcher) {
    const qa = matcher.match(a.method, a.url).query;
    const qb = matcher.match(b.method, b.url).query;
    for (const f of diffJson(qa, qb, 'request.query')) push(f);
  }
  return out;
}

const MULTISTATUS = /<([\w.-]+:)?multistatus[\s>/]/;

/**
 * A WebDAV `multistatus` body (RFC 4918, 13) with its `<response>` elements in a fixed order: their
 * order carries no meaning (a REPORT without a sort, such as `sync-collection` or
 * `addressbook-query`, lists rows in whatever order the database reads them), so two answers with the
 * same responses in another order compare equal. Each response is still compared whole: one with
 * another etag, href or card stays a difference. Any other text is returned unchanged.
 */
export function multistatusAsSet(body: string): string {
  const root = MULTISTATUS.exec(body);
  if (!root) return body;
  const prefix = (root[1] ?? '').replace(/[.]/g, '\\.');
  const response = new RegExp(`<${prefix}response(?=[\\s>])[\\s\\S]*?</${prefix}response\\s*>`, 'g');
  const found = body.match(response) ?? [];
  if (found.length < 2) return body;
  // Placeholders are numbered by first appearance (`<uuid:3>`): sort on their class only.
  const sorted = [...found].sort((x, y) => {
    const cx = canonical(x);
    const cy = canonical(y);
    return cx < cy ? -1 : cx > cy ? 1 : 0;
  });
  let i = 0;
  return body.replace(response, () => sorted[i++] as string);
}

/** Frames of one direction and type: `receive sync_complete`, `send ping`. */
function frameKey(f: Frame): string {
  const type =
    f.data && typeof f.data === 'object' && !Array.isArray(f.data) && typeof f.data.type === 'string'
      ? f.data.type
      : typeof f.data === 'string'
        ? `(text) ${f.data.slice(0, 40)}`
        : '(no type)';
  return `${f.dir} ${type}`;
}

/**
 * WebSocket frames compared by type, not one by one: how many arrive and when depends on timing.
 * A type only one side received is a missing or extra call; for a type both received, the shapes
 * (keys and JSON types over every frame of that type) are compared. Values are not.
 */
export function diffFrames(a: readonly Frame[], b: readonly Frame[], source: Source = 'ws'): Difference[] {
  const group = (frames: readonly Frame[]) => {
    const m = new Map<string, { count: number; shape: Shape }>();
    for (const f of frames) {
      const k = frameKey(f);
      const g = m.get(k) ?? { count: 0, shape: new Map() };
      g.count++;
      addShape(f.data, 'frame', g.shape);
      m.set(k, g);
    }
    return m;
  };
  const ga = group(a);
  const gb = group(b);
  const out: Difference[] = [];
  for (const k of [...new Set([...ga.keys(), ...gb.keys()])].sort()) {
    const x = ga.get(k);
    const y = gb.get(k);
    const key = `WS ${k}`;
    if (!y) out.push({ source, key, path: '(event)', kind: 'missing-call', legacy: x?.count, new: 0 });
    else if (!x) out.push({ source, key, path: '(event)', kind: 'extra-call', legacy: 0, new: y.count });
    else for (const f of diffShapes(x.shape, y.shape)) out.push({ source, key, ...f });
  }
  return out;
}

export type HarComparison = {
  pairs: number;
  identicalPairs: number;
  differences: Difference[];
  /** Calls per key on each side, for the report. */
  counts: Map<string, { legacy: number; new: number }>;
};

/**
 * Pairs two recordings by route key and order of appearance within that key (the n-th call of a
 * route on one side with its n-th call on the other), never line by line: parallel requests and
 * polling reorder a recording. Calls left over on one side are missing or extra calls.
 */
export function compareEntries(
  legacy: readonly Entry[],
  neu: readonly Entry[],
  matcher: RouteMatcher,
  source: Source = 'har',
): HarComparison {
  const byKey = (entries: readonly Entry[]) => {
    const m = new Map<string, { routeId?: string; entries: Entry[] }>();
    for (const e of entries) {
      if (e.frames) continue;
      const { key, routeId } = matcher.match(e.method, e.url);
      const g = m.get(key) ?? { routeId, entries: [] };
      g.entries.push(e);
      m.set(key, g);
    }
    return m;
  };
  const la = byKey(legacy);
  const lb = byKey(neu);
  const differences: Difference[] = [];
  const counts = new Map<string, { legacy: number; new: number }>();
  let pairs = 0;
  let identicalPairs = 0;
  for (const key of [...new Set([...la.keys(), ...lb.keys()])]) {
    const xa = la.get(key)?.entries ?? [];
    const xb = lb.get(key)?.entries ?? [];
    const routeId = la.get(key)?.routeId ?? lb.get(key)?.routeId;
    counts.set(key, { legacy: xa.length, new: xb.length });
    const label: PairLabel = { source, key, ...(routeId ? { routeId } : {}) };
    for (let i = 0; i < Math.max(xa.length, xb.length); i++) {
      const a = xa[i];
      const b = xb[i];
      if (a && b) {
        pairs++;
        const d = diffPair(label, a, b, matcher);
        if (d.length === 0) identicalPairs++;
        differences.push(...d);
      } else if (a) {
        differences.push({ ...label, path: '(call)', kind: 'missing-call', legacy: a.status });
      } else if (b) {
        differences.push({ ...label, path: '(call)', kind: 'extra-call', new: b.status });
      }
    }
  }
  const frames = (entries: readonly Entry[]) => entries.flatMap((e) => e.frames ?? []);
  differences.push(...diffFrames(frames(legacy), frames(neu)));
  return { pairs, identicalPairs, differences, counts };
}

/**
 * Rewrites aliases (`[/\bu5\b/g, 'u3']`) in every string of an entry, and in the numbers that become another
 * number (`1143=21143` rewrites a port answered as `1143`): values that differ on purpose.
 */
export function applyAliases(entry: Entry, aliases: readonly [RegExp | string, string][]): Entry {
  if (aliases.length === 0) return entry;
  const f = (s: string) =>
    aliases.reduce(
      (acc, [from, to]) => (typeof from === 'string' ? acc.split(from).join(to) : acc.replace(from, to)),
      s,
    );
  const j = (v: Json | undefined): Json | undefined => (v === undefined ? v : mapStrings(v, f, f));
  return {
    ...entry,
    url: f(entry.url),
    ...(entry.requestBody !== undefined ? { requestBody: j(entry.requestBody) as Json } : {}),
    ...(entry.responseBody !== undefined ? { responseBody: j(entry.responseBody) as Json } : {}),
    ...(entry.frames
      ? { frames: entry.frames.map((fr) => ({ dir: fr.dir, data: mapStrings(fr.data, f, f) })) }
      : {}),
  };
}

/** `u5=u3,127.0.0.1=host.docker.internal`: whole words, as given on the command line or in G2_ALIASES. */
export function parseAliases(spec: string | undefined): [RegExp, string][] {
  if (!spec) return [];
  return spec
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => {
      const eq = p.indexOf('=');
      if (eq <= 0) throw new Error(`alias "${p}" is not from=to`);
      const from = p.slice(0, eq).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return [new RegExp(`(?<![\\w.-])${from}(?![\\w-])`, 'g'), p.slice(eq + 1)];
    });
}
