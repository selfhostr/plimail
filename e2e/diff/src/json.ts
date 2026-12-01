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

/**
 * Rewrites every string of a JSON value (aliases such as the lab mailbox or a run id). `num` does the same
 * for the numbers (a port the backend answers as a number): it gets the number as a string and may return
 * another one.
 */
export function mapStrings(v: Json, f: (s: string) => string, num?: (s: string) => string): Json {
  if (typeof v === 'string') return f(v);
  if (typeof v === 'number' && num) {
    const to = num(String(v));
    return to !== String(v) && Number.isFinite(Number(to)) ? Number(to) : v;
  }
  if (Array.isArray(v)) return v.map((x) => mapStrings(x, f, num));
  if (v && typeof v === 'object') {
    const out: { [k: string]: Json } = {};
    for (const [k, x] of Object.entries(v)) out[k] = mapStrings(x, f, num);
    return out;
  }
  return v;
}

/** Fields that identify a message: arrays of objects carrying one are paired by it, not by index. */
export const DEFAULT_ID_FIELDS: readonly string[] = ['message_id', 'messageId'];

/** Fields a list is sorted by (the order only matters when these differ between two messages). */
export const DEFAULT_SORT_FIELDS: readonly string[] = [
  'date',
  'internal_date',
  'internalDate',
  'received_at',
  'receivedAt',
  'start',
  'created_at',
  'createdAt',
];

export type DiffOptions = {
  /** Stable id fields (default `message_id`, `messageId`); the first one every element has is used. */
  idFields?: readonly string[];
  /** Fields a list is sorted by (default: dates). */
  sortFields?: readonly string[];
};

type Obj = { [k: string]: Json };

function isObj(v: Json | undefined): v is Obj {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

/**
 * The id field shared by every element of both arrays, when each id is a non-empty string. Ids may
 * repeat: two copies of one message (the contract runs append the same seed to a shared mailbox, and
 * their run ids are aliased to one placeholder) are paired by order of appearance (see `byId`).
 */
function pairingField(a: readonly Json[], b: readonly Json[], fields: readonly string[]): string | null {
  if (a.length === 0 || b.length === 0) return null;
  const all = [...a, ...b];
  if (!all.every(isObj)) return null;
  for (const f of fields) {
    if (all.every((x) => typeof (x as Obj)[f] === 'string' && (x as Obj)[f] !== '')) return f;
  }
  return null;
}

/** Elements by id; the n-th copy of an id (n > 1) is keyed `<id> (n)`. */
function byId(xs: readonly Json[], field: string): Map<string, Obj> {
  const seen = new Map<string, number>();
  const out = new Map<string, Obj>();
  for (const x of xs) {
    const id = canonical((x as Obj)[field] as string);
    const n = (seen.get(id) ?? 0) + 1;
    seen.set(id, n);
    out.set(n === 1 ? id : `${id} (${n})`, x as Obj);
  }
  return out;
}

function sortKey(o: Obj, fields: readonly string[]): string {
  return JSON.stringify(fields.map((f) => (o[f] === undefined ? null : o[f])));
}

/**
 * Arrays of objects with a stable id: elements are paired by it (path `path[]`, compared field by
 * field), those on one side only are `missing-item` / `extra-item` (legacy or new = the id), and
 * `order` is reported once when two common elements come in the other order on the two sides AND
 * their sort fields (dates) differ: with equal sort keys the order is arbitrary.
 */
function diffById(
  a: readonly Json[],
  b: readonly Json[],
  field: string,
  path: string,
  out: Found[],
  opts: DiffOptions,
): void {
  const ma = byId(a, field);
  const mb = byId(b, field);
  for (const id of ma.keys())
    if (!mb.has(id)) out.push({ path: `${path}[]`, kind: 'missing-item', legacy: id });
  for (const id of mb.keys()) if (!ma.has(id)) out.push({ path: `${path}[]`, kind: 'extra-item', new: id });
  const common = [...ma.keys()].filter((id) => mb.has(id));
  for (const id of common) diffJson(ma.get(id), mb.get(id), `${path}[]`, out, opts);
  const posB = new Map([...mb.keys()].map((id, i) => [id, i]));
  const sortFields = opts.sortFields ?? DEFAULT_SORT_FIELDS;
  for (let i = 0; i < common.length; i++) {
    for (let j = i + 1; j < common.length; j++) {
      const x = common[i] as string;
      const y = common[j] as string;
      if ((posB.get(x) as number) < (posB.get(y) as number)) continue;
      // x before y in the old list, y before x in the new one
      if (sortKey(ma.get(x) as Obj, sortFields) === sortKey(ma.get(y) as Obj, sortFields)) continue;
      out.push({ path: `${path}[]`, kind: 'order', legacy: x, new: y });
      return;
    }
  }
}

/**
 * Structural diff of two JSON values: keys, types, null vs absent, array lengths, and scalar values
 * (after placeholders lost their numbers). Arrays of objects with a Message-ID (or another declared
 * id field) are paired by it (see `diffById`); other array elements are compared by index under
 * `path[]`.
 */
export function diffJson(
  a: Value,
  b: Value,
  path: string,
  out: Found[] = [],
  opts: DiffOptions = {},
): Found[] {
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
    const field = pairingField(a, b, opts.idFields ?? DEFAULT_ID_FIELDS);
    if (field) {
      diffById(a, b, field, path, out, opts);
      return out;
    }
    if (a.length !== b.length) out.push({ path, kind: 'length', legacy: a.length, new: b.length });
    for (let i = 0; i < Math.min(a.length, b.length); i++) diffJson(a[i], b[i], `${path}[]`, out, opts);
    return out;
  }
  if (ta === 'object') {
    const oa = idKeys(a as { [k: string]: Json });
    const ob = idKeys(b as { [k: string]: Json });
    const keys = [...Object.keys(oa), ...Object.keys(ob).filter((k) => !(k in oa))];
    for (const k of keys) diffJson(oa[k], ob[k], `${path}.${k}`, out, opts);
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
