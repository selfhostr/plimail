// Proof that a user receives mail at the address of one of their mail accounts
// (specs/api/accounts.md#address-verification). `email_address` is free text at account creation, and an IMAP
// login proves nothing about it (the user picks the server), so anything that grants access by address must
// ask here instead of reading `email_accounts.email_address`:
// - isVerifiedAddressOf(db, userId, address): does this user hold a verified account with this address?
// - verifiedAddressesOf(db, userId): the user's verified addresses, normalized;
// - verifiedAddressHolders(db, addresses): for each address, the users who verified it.
// The code goes out through the system email, never through the account's own SMTP server.
// Addresses compare in one form only, `normalizeAddress` (here, in JS): the SQL compares stored values.
import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import { domainToASCII } from 'node:url';
import type { Database } from '@plimail/core';
import { sql } from 'kysely';
import type { AddressVerificationRow, VerificationSendCounts } from './store.ts';

export const CODE_TTL_MS = 30 * 60_000;
export const MAX_ATTEMPTS = 5;
/** A proof counts for a year; then the user verifies the address again. */
export const PROOF_VALID_MS = 365 * 24 * 60 * 60_000;
/**
 * Send limits: per user and address, per user, per address whoever sends, for the whole instance (sign-up may
 * be open: many accounts must not turn the system email into a flood of outside addresses), and per client
 * address (in memory, checked last so only real sends count).
 */
export const SEND_LIMITS = {
  pairMinute: 1,
  userHour: 10,
  userDay: 20,
  addressHour: 5,
  instanceHour: 200,
  ipHour: 30,
} as const;

/** The local part as typed in an address: printable ASCII, none of the characters that make a list. */
const LOCAL = /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~.-]{1,64}$/;

/**
 * The one comparable form of an address: an ASCII local part (lower case) and an IDNA (ASCII) domain, lower
 * case, with at least one dot. Null for anything else, which can never be verified: a non-ASCII local part,
 * spaces, a list, quotes, a bad domain.
 */
export function normalizeAddress(address: string): string | null {
  const a = address.trim();
  const at = a.lastIndexOf('@');
  if (at < 1 || at === a.length - 1 || a.length > 254) return null;
  const local = a.slice(0, at);
  const domainRaw = a.slice(at + 1);
  if (!LOCAL.test(local) || local.startsWith('.') || local.endsWith('.') || local.includes('..')) return null;
  // domainToASCII reads a URL host: it would stop at one of these, or decode it, and give another domain.
  if (/[\s@,;<>"\\/:?#%[\]()]/.test(domainRaw)) return null;
  const domain = domainToASCII(domainRaw.toLowerCase()).replace(/\.$/, '');
  if (!domain || !/^[a-z0-9.-]+$/.test(domain) || !domain.includes('.') || domain.includes('..')) return null;
  return `${local.toLowerCase()}@${domain}`;
}

/** 8 random digits. */
export function newCode(): string {
  return String(randomInt(0, 100_000_000)).padStart(8, '0');
}

/** The code as typed: spaces and dashes dropped. */
export const cleanCode = (typed: string): string => typed.replace(/[\s-]/g, '');

/** The key the codes are hashed with, derived from ENCRYPTION_KEY for this use only. */
export function verificationKey(encryptionKey: string): Buffer {
  return createHmac('sha256', encryptionKey).update('plimail address verification v1').digest();
}

/** HMAC of a code, bound to the account and the (normalized) address it was sent to. */
export function codeHash(key: Buffer, accountId: string, address: string, code: string): string {
  return createHmac('sha256', key).update(`${accountId}\n${address}\n${code}`).digest('hex');
}

export function sameHash(a: string, b: string): boolean {
  const x = Buffer.from(a, 'hex');
  const y = Buffer.from(b, 'hex');
  return x.length === y.length && x.length > 0 && timingSafeEqual(x, y);
}

/** True when the row proves the account's current address (unchanged since, and proven less than a year ago). */
export function provesAddress(
  row: AddressVerificationRow | undefined,
  emailAddress: string,
  now: number = Date.now(),
): boolean {
  return (
    !!row?.verified_at &&
    row.account_email === emailAddress &&
    row.address === normalizeAddress(emailAddress) &&
    now - row.verified_at.getTime() < PROOF_VALID_MS
  );
}

/** Which send limit the counts break, or null. */
export function sendLimitHit(counts: VerificationSendCounts): { windowMs: number } | null {
  if (counts.pairMinute > SEND_LIMITS.pairMinute) return { windowMs: 60_000 };
  if (
    counts.addressHour > SEND_LIMITS.addressHour ||
    counts.userHour > SEND_LIMITS.userHour ||
    counts.instanceHour > SEND_LIMITS.instanceHour
  ) {
    return { windowMs: 3_600_000 };
  }
  if (counts.userDay > SEND_LIMITS.userDay) return { windowMs: 86_400_000 };
  return null;
}

// ── For the features that grant access by address ────────────────────────────────────────────────────

/** Accounts whose address is proven, as SQL: join it on `email_accounts` aliased `e`, proof aliased `v`. */
const PROVEN = sql`v.account_id = e.id AND v.verified_at IS NOT NULL AND v.account_email = e.email_address
  AND v.verified_at > now() - ${PROOF_VALID_MS / 1000}::int * interval '1 second'`;

/** True when the user has a mail account whose address is `address` and was verified. */
export async function isVerifiedAddressOf(db: Database, userId: string, address: string): Promise<boolean> {
  const wanted = normalizeAddress(address);
  if (!wanted) return false;
  const { rows } = await sql<{ ok: number }>`
    SELECT 1 AS ok FROM email_accounts e JOIN email_account_verifications v ON ${PROVEN}
    WHERE e.user_id = ${userId} AND v.user_id = ${userId} AND v.address = ${wanted}
    LIMIT 1`.execute(db);
  return rows.length > 0;
}

/** The verified addresses of the user's mail accounts, normalized, each once. */
export async function verifiedAddressesOf(db: Database, userId: string): Promise<string[]> {
  const { rows } = await sql<{ address: string }>`
    SELECT DISTINCT v.address FROM email_accounts e JOIN email_account_verifications v ON ${PROVEN}
    WHERE e.user_id = ${userId} AND v.user_id = ${userId}
    ORDER BY 1`.execute(db);
  return rows.map((r) => r.address);
}

/**
 * For each of these addresses, the users who verified it, keyed by the normalized address; an address
 * nobody verified, or that cannot be normalized, is absent.
 */
export async function verifiedAddressHolders(
  db: Database,
  addresses: string[],
): Promise<Map<string, string[]>> {
  const wanted = [...new Set(addresses.map(normalizeAddress).filter((a): a is string => !!a))];
  const out = new Map<string, string[]>();
  if (!wanted.length) return out;
  const { rows } = await sql<{ address: string; user_id: string }>`
    SELECT DISTINCT v.address, e.user_id FROM email_accounts e JOIN email_account_verifications v ON ${PROVEN}
    WHERE v.address = ANY(${wanted}::text[]) AND v.user_id = e.user_id
    ORDER BY 1, 2`.execute(db);
  for (const r of rows) out.set(r.address, [...(out.get(r.address) ?? []), r.user_id]);
  return out;
}

/**
 * SQL: true when the user in column `userColumn` holds a current proof for the normalized address in column
 * `addressColumn`. For queries that join many rows (calendar shares).
 */
export function provenAddressSql(userColumn: string, addressColumn: string) {
  return sql<boolean>`EXISTS (
    SELECT 1 FROM email_accounts pe JOIN email_account_verifications pv ON pv.account_id = pe.id
    WHERE pe.user_id = ${sql.ref(userColumn)} AND pv.user_id = pe.user_id
      AND pv.address = ${sql.ref(addressColumn)} AND pv.verified_at IS NOT NULL
      AND pv.account_email = pe.email_address
      AND pv.verified_at > now() - ${PROOF_VALID_MS / 1000}::int * interval '1 second'
  )`;
}

/** SQL: the first verified address (by account creation) of the user in column `userColumn`, or NULL. */
export function firstVerifiedAddressSql(userColumn: string) {
  return sql<string | null>`(
    SELECT pv.address FROM email_accounts pe JOIN email_account_verifications pv ON pv.account_id = pe.id
    WHERE pe.user_id = ${sql.ref(userColumn)} AND pv.user_id = pe.user_id AND pv.verified_at IS NOT NULL
      AND pv.account_email = pe.email_address
      AND pv.verified_at > now() - ${PROOF_VALID_MS / 1000}::int * interval '1 second'
    ORDER BY pe.created_at LIMIT 1
  )`;
}
