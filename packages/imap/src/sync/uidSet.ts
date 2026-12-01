// IMAP UID sets ("1:5,7,9:12"), RFC 9051 sequence-set syntax restricted to UIDs.
// Sets are kept as sorted, merged inclusive ranges so that a server answer such as
// VANISHED (EARLIER) 1:4000000000 never has to be expanded into an array.

export type Uid = number;
export type UidRange = readonly [lo: Uid, hi: Uid];

const MAX_UID = 0xffffffff;

function isUid(n: number): boolean {
  return Number.isInteger(n) && n >= 1 && n <= MAX_UID;
}

function parseUid(token: string, star: Uid | undefined): Uid {
  if (token === '*') {
    if (star === undefined) throw new Error('UID set uses * but the largest UID is unknown');
    return star;
  }
  if (!/^[1-9][0-9]*$/.test(token)) throw new Error(`Invalid UID in set: ${JSON.stringify(token)}`);
  const n = Number(token);
  if (!isUid(n)) throw new Error(`UID out of range: ${token}`);
  return n;
}

/** Sorts and merges ranges; adjacent ranges (5:6 and 7:9) become one. */
export function normalizeRanges(ranges: Iterable<UidRange>): UidRange[] {
  const sorted = [...ranges]
    .map(([a, b]): UidRange => (a <= b ? [a, b] : [b, a]))
    .sort((x, y) => x[0] - y[0]);
  const out: Array<[Uid, Uid]> = [];
  for (const [lo, hi] of sorted) {
    const last = out[out.length - 1];
    if (last && lo <= last[1] + 1) last[1] = Math.max(last[1], hi);
    else out.push([lo, hi]);
  }
  return out;
}

/**
 * Parses a UID set. `star` is the value `*` stands for (the largest UID in the mailbox); a set
 * that uses `*` without it is refused rather than guessed. Ranges may be written backwards.
 */
export function parseUidSet(text: string, star?: Uid): UidRange[] {
  const trimmed = text.trim();
  if (trimmed === '') return [];
  const ranges: UidRange[] = [];
  for (const part of trimmed.split(',')) {
    const bounds = part.split(':');
    if (bounds.length === 1) {
      const u = parseUid(bounds[0] as string, star);
      ranges.push([u, u]);
    } else if (bounds.length === 2) {
      ranges.push([parseUid(bounds[0] as string, star), parseUid(bounds[1] as string, star)]);
    } else {
      throw new Error(`Invalid UID set element: ${JSON.stringify(part)}`);
    }
  }
  return normalizeRanges(ranges);
}

export function rangesFromUids(uids: Iterable<Uid>): UidRange[] {
  const ranges: UidRange[] = [];
  for (const u of uids) {
    if (!isUid(u)) throw new Error(`Invalid UID: ${u}`);
    ranges.push([u, u]);
  }
  return normalizeRanges(ranges);
}

/** Accepts either a server-formatted set or a plain list. */
export function toRanges(set: string | Iterable<Uid>): UidRange[] {
  return typeof set === 'string' ? parseUidSet(set) : rangesFromUids(set);
}

/** Membership test by binary search over normalized ranges. */
export function rangesHas(ranges: readonly UidRange[], uid: Uid): boolean {
  let lo = 0;
  let hi = ranges.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const r = ranges[mid] as UidRange;
    if (uid < r[0]) hi = mid - 1;
    else if (uid > r[1]) lo = mid + 1;
    else return true;
  }
  return false;
}

export function formatRanges(ranges: readonly UidRange[]): string {
  return ranges.map(([lo, hi]) => (lo === hi ? String(lo) : `${lo}:${hi}`)).join(',');
}

/** Compact UID set for a command, never using `*` (see the RFC 3501 `n:*` quirk). */
export function formatUidSet(uids: Iterable<Uid>): string {
  return formatRanges(rangesFromUids(uids));
}

/** Splits UIDs into batches of at most `size`, newest (highest UID) first. */
export function batchNewestFirst(uids: Iterable<Uid>, size: number): Uid[][] {
  if (!Number.isInteger(size) || size < 1) throw new Error(`Invalid batch size: ${size}`);
  const sorted = [...new Set(uids)].sort((a, b) => b - a);
  const batches: Uid[][] = [];
  for (let i = 0; i < sorted.length; i += size) batches.push(sorted.slice(i, i + size));
  return batches;
}
