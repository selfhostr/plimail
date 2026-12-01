import type { ImapFlow } from 'imapflow';
import { type FetchedIdentity, fetchIdentities } from './types.ts';

/** A stored Message-ID cut at this many characters (as the old backend stored header fields) matches the full one by prefix. */
export const STORED_ID_LIMIT = 500;

/**
 * The ref was read under another UIDVALIDITY than the selected mailbox has now: its UID may name another
 * message. Checked under the action's own mailbox lock. A ref without one, or a server that does not say,
 * is not refused here (the Message-ID check still runs).
 */
export function uidValidityChanged(client: ImapFlow, ref: { uidValidity?: number | undefined }): boolean {
  const current = client.mailbox ? client.mailbox.uidValidity : undefined;
  if (ref.uidValidity === undefined || current === undefined || current === null) return false;
  return Number(current) !== ref.uidValidity;
}

export function normalizeMessageId(id: string | null | undefined): string | null {
  if (!id) return null;
  const trimmed = id.replace(/\s+/g, '').replace(/^</, '').replace(/>$/, '');
  return trimmed === '' ? null : trimmed;
}

/**
 * Both sides carry an ID: they must be the same. One side carries one and the other not: different messages.
 * Neither carries one: `null`, the caller needs other evidence.
 */
export function compareMessageIds(
  expected: string | null | undefined,
  actual: string | null | undefined,
): boolean | null {
  const a = normalizeMessageId(expected);
  const b = normalizeMessageId(actual);
  if (a === null && b === null) return null;
  if (a === null || b === null) return false;
  if (a === b) return true;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  return short.length === STORED_ID_LIMIT && long.startsWith(short);
}

/** What the caller's cache knows about a message that has no Message-ID. */
export type ExpectedFallback = {
  from: string | null;
  subject: string | null;
  internalDate: Date | string | null;
};

export type IdentityVerdict = 'match' | 'mismatch' | 'absent' | 'unprovable';

const DAY = 86_400_000;

function envelopeFrom(identity: FetchedIdentity): string | null {
  return identity.envelope?.from?.[0]?.address?.toLowerCase() ?? null;
}

function sameInstant(a: Date | string | null | undefined, b: Date | string | null | undefined): boolean {
  if (!a || !b) return false;
  const x = new Date(a).getTime();
  const y = new Date(b).getTime();
  return Number.isFinite(x) && x === y;
}

/** Same sender, subject (when the envelope has one) and INTERNALDATE as the expectation. */
function matchesFallback(identity: FetchedIdentity, expected: ExpectedFallback): boolean {
  if (!sameInstant(identity.internalDate, expected.internalDate)) return false;
  if ((envelopeFrom(identity) ?? '') !== (expected.from ?? '').toLowerCase()) return false;
  const subject = identity.envelope?.subject;
  return !subject || subject === expected.subject;
}

/** Another message within a few days that looks the same: a search failure counts as one. */
async function hasTwin(
  client: ImapFlow,
  uid: number,
  expected: ExpectedFallback,
  identity: FetchedIdentity,
): Promise<boolean> {
  try {
    const date = new Date(identity.internalDate ?? expected.internalDate ?? 0).getTime();
    const hits = await client.search(
      { since: new Date(date - 3 * DAY), before: new Date(date + 3 * DAY) },
      { uid: true },
    );
    if (!Array.isArray(hits)) return true;
    const others = hits.filter((u) => u !== uid);
    const found = await fetchIdentities(client, others);
    for (const other of found.values()) if (matchesFallback(other, expected)) return true;
    return false;
  } catch {
    return true;
  }
}

/**
 * Decides whether the message the server holds under `uid` is the one the caller means. `identity` is what the
 * server returned (undefined = no such UID). Only "match" permits an expunge.
 */
export async function verifyIdentity(
  client: ImapFlow,
  uid: number,
  identity: FetchedIdentity | undefined,
  expectedId: string | null,
  fallback?: ExpectedFallback,
): Promise<IdentityVerdict> {
  if (!identity) return 'absent';
  const verdict = compareMessageIds(expectedId, identity.envelope?.messageId);
  if (verdict !== null) return verdict ? 'match' : 'mismatch';
  if (!fallback) return 'unprovable';
  if (!matchesFallback(identity, fallback)) return 'mismatch';
  return (await hasTwin(client, uid, fallback, identity)) ? 'unprovable' : 'match';
}
