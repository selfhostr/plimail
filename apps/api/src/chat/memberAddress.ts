// The mail address an organisation admin gives a member (specs/api/chat-decorations.md): it only tells the other
// members who an address is, to draw that person's decoration beside a mail. It opens no access. One address belongs to
// one member per organisation, compared in the one normalized form of accounts/addressVerification.ts.
import type { Database } from '@plimail/core';
import { sql } from 'kysely';
import { normalizeAddress } from '../accounts/addressVerification.ts';

const isUniqueViolation = (err: unknown) => (err as { code?: string })?.code === '23505';

export class InvalidAddressError extends Error {}
export class AddressTakenError extends Error {}

/** Sets (a string), clears (null or blank) the address of a member. Throws `InvalidAddressError`/`AddressTakenError`. */
export async function setMemberAddress(
  db: Database,
  orgId: string,
  userId: string,
  email: string | null,
): Promise<void> {
  const trimmed = email?.trim() ?? '';
  if (trimmed === '') {
    await sql`DELETE FROM chat_member_addresses
      WHERE org_id = ${orgId}::uuid AND user_id = ${userId}::uuid`.execute(db);
    return;
  }
  const address = normalizeAddress(trimmed);
  if (!address) throw new InvalidAddressError();
  try {
    await sql`
      INSERT INTO chat_member_addresses (org_id, user_id, address)
      VALUES (${orgId}::uuid, ${userId}::uuid, ${address})
      ON CONFLICT (org_id, user_id) DO UPDATE SET address = EXCLUDED.address`.execute(db);
  } catch (err) {
    // The unique key on (org, address): another member of the organisation has it.
    if (isUniqueViolation(err)) throw new AddressTakenError();
    throw err;
  }
}
