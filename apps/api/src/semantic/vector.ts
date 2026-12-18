// Storage format of a message vector (migration 0082): a little-endian float32 scale, then one int8 per
// dimension. The vectors are L2 normalised, so the cosine of two of them is their dot product; the scale is
// max |x| / 127, which keeps the error of a score under 1 % (specs/search-semantic.md#storage).

export function encodeVector(v: Float32Array): Buffer {
  let max = 0;
  for (const x of v) max = Math.max(max, Math.abs(x));
  const scale = max > 0 ? max / 127 : 1;
  const out = Buffer.alloc(4 + v.length);
  out.writeFloatLE(scale, 0);
  for (let i = 0; i < v.length; i++)
    out.writeInt8(Math.max(-127, Math.min(127, Math.round(v[i]! / scale))), 4 + i);
  return out;
}

/** The cosine of a normalised `query` and a stored vector; NaN when the stored one has another size. */
export function scoreVector(query: Float32Array, stored: Uint8Array): number {
  if (stored.length !== query.length + 4) return Number.NaN;
  const view = new DataView(stored.buffer, stored.byteOffset, stored.byteLength);
  const scale = view.getFloat32(0, true);
  let dot = 0;
  for (let i = 0; i < query.length; i++) dot += query[i]! * view.getInt8(4 + i);
  return dot * scale;
}

export function normalize(v: Float32Array): Float32Array {
  let n = 0;
  for (const x of v) n += x * x;
  n = Math.sqrt(n) || 1;
  for (let i = 0; i < v.length; i++) v[i] = v[i]! / n;
  return v;
}

/**
 * Reciprocal rank fusion (k = 60): each list is best first, an id scores the sum of 1 / (k + rank) over the
 * lists it is in. Ties keep the order of the first list that has the id (the full-text one, newest first).
 */
export function fuseRanks(lists: string[][], k = 60): string[] {
  const score = new Map<string, number>();
  const first = new Map<string, number>();
  let seen = 0;
  for (const list of lists) {
    list.forEach((id, i) => {
      if (!first.has(id)) first.set(id, seen++);
      score.set(id, (score.get(id) ?? 0) + 1 / (k + i + 1));
    });
  }
  return [...score.keys()].sort((a, b) => score.get(b)! - score.get(a)! || first.get(a)! - first.get(b)!);
}
