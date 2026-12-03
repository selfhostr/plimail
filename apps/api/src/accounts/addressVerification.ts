// Proof that a user receives mail at the address of one of their mail accounts
// (specs/api/accounts.md#address-verification). `email_address` is free text at account creation, and an IMAP
// login proves nothing about it (the user picks the server), so anything that grants access by address must
// ask here instead of reading `email_accounts.email_address`:
// - isVerifiedAddressOf(db, userId, address): does this user hold a verified account with this address?
// - verifiedAddressesOf(db, userId): the user's verified addresses, lower case;
// - verifiedAddressHolders(db, addresses): for each address, the users who verified it.
// The code goes out through the system email, never through the account's own SMTP server.
import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import type { Database } from '@plimail/core';
import { sql } from 'kysely';
import type { AddressVerificationRow } from './store.ts';

export const CODE_TTL_MS = 30 * 60_000;
export const MAX_ATTEMPTS = 5;
export const RESEND_AFTER_MS = 60_000;
export const SENDS_PER_HOUR = 5;
const HOUR_MS = 60 * 60_000;

/** How addresses compare: trimmed, lower case. */
export const normalizeAddress = (address: string): string => address.trim().toLowerCase();

/** A plausible single address: something@domain, no spaces, no list. */
export function isPlainAddress(address: string): boolean {
  return /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/.test(address.trim()) && address.trim().length <= 254;
}

/** 8 random digits. */
export function newCode(): string {
  return String(randomInt(0, 100_000_000)).padStart(8, '0');
}

/** The code as typed: spaces and dashes dropped. */
export const cleanCode = (typed: string): string => typed.replace(/[\s-]/g, '');

/** HMAC of a code, bound to the account and the address it was sent to. */
export function codeHash(key: string, accountId: string, address: string, code: string): string {
  return createHmac('sha256', key)
    .update(`${accountId}\n${normalizeAddress(address)}\n${code}`)
    .digest('hex');
}

export function sameHash(a: string, b: string): boolean {
  const x = Buffer.from(a, 'hex');
  const y = Buffer.from(b, 'hex');
  return x.length === y.length && x.length > 0 && timingSafeEqual(x, y);
}

/** True when the row proves the account's current address. */
export function provesAddress(row: AddressVerificationRow | undefined, emailAddress: string): boolean {
  return !!row?.verified_at && row.address === normalizeAddress(emailAddress);
}

/** Milliseconds to wait before another send, or 0. */
export function sendWait(row: AddressVerificationRow | undefined, now: number): number {
  if (!row) return 0;
  const sinceLast = row.sent_at ? now - row.sent_at.getTime() : Number.POSITIVE_INFINITY;
  if (sinceLast < RESEND_AFTER_MS) return RESEND_AFTER_MS - sinceLast;
  const windowStart = row.sends_since?.getTime();
  if (windowStart !== undefined && now - windowStart < HOUR_MS && row.sends >= SENDS_PER_HOUR) {
    return windowStart + HOUR_MS - now;
  }
  return 0;
}

/** The row after a code was sent at `now`. */
export function afterSend(
  previous: AddressVerificationRow | undefined,
  base: { accountId: string; userId: string; address: string; hash: string },
  now: number,
): AddressVerificationRow {
  const windowStart = previous?.sends_since?.getTime();
  const sameWindow = windowStart !== undefined && now - windowStart < HOUR_MS;
  const address = normalizeAddress(base.address);
  return {
    account_id: base.accountId,
    user_id: base.userId,
    address,
    // A proof for another address is not kept once a code goes to a new one.
    verified_at: previous?.address === address ? previous.verified_at : null,
    code_hash: base.hash,
    code_expires_at: new Date(now + CODE_TTL_MS),
    attempts: 0,
    sent_at: new Date(now),
    sends: sameWindow ? (previous?.sends ?? 0) + 1 : 1,
    sends_since: sameWindow ? (previous?.sends_since ?? new Date(now)) : new Date(now),
  };
}

// ── For the features that grant access by address ────────────────────────────────────────────────────

/** Accounts whose address is proven, as SQL: join it on `email_accounts` aliased `e`. */
const VERIFIED = sql`EXISTS (
  SELECT 1 FROM email_account_verifications v
  WHERE v.account_id = e.id AND v.verified_at IS NOT NULL AND v.address = lower(trim(e.email_address))
)`;

/** True when the user has a mail account whose address is `address` and was verified (any case). */
export async function isVerifiedAddressOf(db: Database, userId: string, address: string): Promise<boolean> {
  const wanted = normalizeAddress(address);
  if (!wanted) return false;
  const { rows } = await sql<{ ok: number }>`
    SELECT 1 AS ok FROM email_accounts e
    WHERE e.user_id = ${userId} AND lower(trim(e.email_address)) = ${wanted} AND ${VERIFIED}
    LIMIT 1`.execute(db);
  return rows.length > 0;
}

/** The verified addresses of the user's mail accounts, lower case, each once. */
export async function verifiedAddressesOf(db: Database, userId: string): Promise<string[]> {
  const { rows } = await sql<{ email: string }>`
    SELECT DISTINCT lower(trim(e.email_address)) AS email FROM email_accounts e
    WHERE e.user_id = ${userId} AND ${VERIFIED}`.execute(db);
  return rows.map((r) => r.email);
}

/** For each of these addresses (lower case), the users who verified it; an address nobody verified is absent. */
export async function verifiedAddressHolders(
  db: Database,
  addresses: string[],
): Promise<Map<string, string[]>> {
  const wanted = [...new Set(addresses.map(normalizeAddress).filter(Boolean))];
  const out = new Map<string, string[]>();
  if (!wanted.length) return out;
  const { rows } = await sql<{ email: string; user_id: string }>`
    SELECT DISTINCT lower(trim(e.email_address)) AS email, e.user_id FROM email_accounts e
    WHERE lower(trim(e.email_address)) = ANY(${wanted}::text[]) AND ${VERIFIED}
    ORDER BY 1, 2`.execute(db);
  for (const r of rows) out.set(r.email, [...(out.get(r.email) ?? []), r.user_id]);
  return out;
}
