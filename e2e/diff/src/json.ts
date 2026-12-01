import type { Json, Kind, Value } from './types.ts';

export type Found = { path: string; kind: Kind; legacy?: Value; new?: Value };

export type JsonType = 'null' | 'boolean' | 'number' | 'string' | 'array' | 'object';

export function typeOf(v: Json): JsonType {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  return typeof v as JsonType;
}

/**
 * Placeholders of the normalizer are numbered by first appearance in each recording (`<uuid:3>`):
 * two recordings number them differently, so only the class is compared (`<uuid>`).
 */
export function canonical(v: string): string {
  return v.replace(/<(uuid|id):\d+>/g, '<$1>');
}

const ID_KEY = /^(?:<(?:uuid|id):\d+>|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

/**
 * Object keys that are ids (`byAccount: { "<uuid>": ... }`: the normalizer leaves keys alone) differ
 * between two recordings: they become `<id#1>`, `<id#2>`... in their order of appearance.
 */
export function idKeys(o: { [k: string]: Json }): { [k: string]: Json } {
  let n = 0;
  const out: { [k: string]: Json } = {};
  for (const [k, v] of Object.entries(o)) out[ID_KEY.test(k) ? `<id#${++n}>` : k] = v;
  return out;
}

/** Rewrites every string of a JSON value (aliases such as the lab mailbox or a run id). */
export function mapStrings(v: Json, f: (s: string) => string): Json {
  if (typeof v === 'string') return f(v);
  if (Array.isArray(v)) return v.map((x) => mapStrings(x, f));
  if (v && typeof v === 'object') {
    const out: { [k: string]: Json } = {};
    for (const [k, x] of Object.entries(v)) out[k] = mapStrings(x, f);
    return out;
  }
  return v;
}

/**
 * Structural diff of two JSON values: keys, types, null vs absent, array lengths, and scalar values
 * (after placeholders lost their numbers). Array elements are compared by index under `path[]`.
 */
export function diffJson(a: Value, b: Value, path: string, out: Found[] = []): Found[] {
  if (a === undefined && b === undefined) return out;
  if (a === undefined) {
    out.push({ path, kind: b === null ? 'null-vs-absent' : 'extra-key', legacy: undefined, new: b });
    return out;
  }
  if (b === undefined) {
    out.push({ path, kind: a === null ? 'null-vs-absent' : 'missing-key', legacy: a, new: undefined });
    return out;
  }
  const ta = typeOf(a);
  const tb = typeOf(b);
  if (ta !== tb) {
    out.push({ path, kind: 'type', legacy: a, new: b });
    return out;
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) out.push({ path, kind: 'length', legacy: a.length, new: b.length });
    for (let i = 0; i < Math.min(a.length, b.length); i++) diffJson(a[i], b[i], `${path}[]`, out);
    return out;
  }
  if (ta === 'object') {
    const oa = idKeys(a as { [k: string]: Json });
    const ob = idKeys(b as { [k: string]: Json });
    const keys = [...Object.keys(oa), ...Object.keys(ob).filter((k) => !(k in oa))];
    for (const k of keys) diffJson(oa[k], ob[k], `${path}.${k}`, out);
    return out;
  }
  const same = typeof a === 'string' ? canonical(a) === canonical(b as string) : a === b;
  if (!same) out.push({ path, kind: 'value', legacy: a, new: b });
  return out;
}

/** Path -> JSON types seen there, over many values (WebSocket frames of one type). */
export type Shape = Map<string, Set<JsonType>>;

export function addShape(v: Json, path: string, shape: Shape): Shape {
  const t = typeOf(v);
  const types = shape.get(path) ?? new Set<JsonType>();
  types.add(t);
  shape.set(path, types);
  if (Array.isArray(v)) for (const x of v) addShape(x, `${path}[]`, shape);
  else if (t === 'object')
    for (const [k, x] of Object.entries(v as object)) addShape(x, `${path}.${k}`, shape);
  return shape;
}

function parentOf(path: string): string | null {
  const m = /^(.*)(\.[^.[\]]+|\[\])$/.exec(path);
  return m ? (m[1] ?? null) : null;
}

const typeList = (s: Set<JsonType>) => [...s].sort().join('|');

/**
 * Compares two shapes: a path only one side has (when the other side has its parent as the same
 * container, so one difference is not reported for each child), and paths whose sets of types differ.
 */
export function diffShapes(a: Shape, b: Shape, out: Found[] = []): Found[] {
  const reachable = (path: string, other: Shape, self: Shape) => {
    const parent = parentOf(path);
    if (parent === null) return true;
    const mine = self.get(parent);
    const theirs = other.get(parent);
    return !!mine && !!theirs && typeList(mine) === typeList(theirs);
  };
  for (const [path, types] of a) {
    const other = b.get(path);
    if (!other) {
      if (reachable(path, b, a)) out.push({ path, kind: 'missing-key', legacy: typeList(types) });
    } else if (typeList(types) !== typeList(other)) {
      out.push({ path, kind: 'type', legacy: typeList(types), new: typeList(other) });
    }
  }
  for (const [path, types] of b) {
    if (!a.has(path) && reachable(path, a, b)) out.push({ path, kind: 'extra-key', new: typeList(types) });
  }
  return out;
}
