// Mail sent on to an address outside the user's own mailboxes is how a stolen session turns into a quiet,
// lasting leak. So a NEW external forward or redirect target, on any of the paths that can create one (server
// filters, the old filters screen, a raw Sieve script, Plimail's inbox rules), needs a fresh re-authentication
// (`requireReauth`: the current password, or a sign-in of the last 10 minutes), and each one is written to
// `auth_events` as `mail_forward_added`. Targets that were already there, and the user's own addresses, need
// nothing. specs/api/sieve.md#forwarding-to-a-new-address.
import { sql } from 'kysely';
import { logAuthEvent } from '../auth/events.ts';
import { clientIp } from '../auth/http.ts';
import { requireReauth } from '../routes/auth.ts';
import type { Ctx } from '../routes/helpers.ts';

export const FORWARD_EVENT = 'mail_forward_added';
/** The body field the password comes in, on every route that can add a forward. */
export const FORWARD_PASSWORD_FIELD = 'currentPassword';

/** An address as compared here: lower case, the `+tag` of its local part dropped (RFC 5233 subaddress). */
export function addressKey(address: string): string {
  const s = address.trim().toLowerCase();
  const at = s.lastIndexOf('@');
  if (at < 1) return s;
  return `${s.slice(0, at).split('+')[0]}${s.slice(at)}`;
}

/** The domain of a target, for the log; never the whole address. */
export function targetDomain(address: string): string {
  const s = address.trim().toLowerCase();
  const at = s.lastIndexOf('@');
  return at < 0 ? '' : s.slice(at + 1);
}

/** Every address of the user's mail accounts and their aliases, as `addressKey`s. */
export async function userAddressKeys(db: Ctx['var']['deps']['db'], userId: string): Promise<Set<string>> {
  const { rows } = await sql<{ email: string | null }>`
    SELECT email_address AS email FROM email_accounts WHERE user_id = ${userId}
    UNION SELECT al.email FROM account_aliases al JOIN email_accounts a ON a.id = al.account_id
      WHERE a.user_id = ${userId}`.execute(db);
  return new Set(rows.flatMap((r) => (r.email ? [addressKey(r.email)] : [])));
}

/** The targets of `after` that are neither in `before` nor one of `own` (keys), each once. */
export function newTargets(
  before: Iterable<string>,
  after: Iterable<string>,
  own: ReadonlySet<string>,
): string[] {
  const known = new Set([...before].map(addressKey));
  const out: string[] = [];
  for (const t of after) {
    const key = addressKey(t);
    if (!key || known.has(key) || own.has(key)) continue;
    known.add(key);
    out.push(t.trim());
  }
  return out;
}

export type ForwardUser = { username: string; hash: string | null };

/**
 * What the check needs from the database, read up front: inside a ManageSieve session the account's advisory
 * lock holds a pooled connection, and no other query should wait for one there. Null when the user is gone.
 */
export async function forwardUser(c: Ctx): Promise<ForwardUser | null> {
  const user = await c
    .get('deps')
    .db.selectFrom('users')
    .select(['username', 'password_hash'])
    .where('id', '=', c.get('userId'))
    .executeTakeFirst();
  return user ? { username: user.username, hash: user.password_hash } : null;
}

/**
 * Null when `targets` is empty or the user re-authenticated (the password in `given`, or a recent sign-in);
 * otherwise the refusal to send (`403 reauth_required`, `403 wrong_password`, `429`, `400`). No database query.
 * Nothing is logged here: call `logForwardsAdded` once the write succeeded.
 */
export async function reauthForForwards(
  c: Ctx,
  user: ForwardUser | null,
  targets: readonly string[],
  given: unknown,
): Promise<Response | null> {
  if (targets.length === 0) return null;
  if (!user) return c.json({ error: 'Not authenticated' }, 401);
  return requireReauth(c, user, given, {
    field: FORWARD_PASSWORD_FIELD,
    what: 'forward mail to a new address',
  });
}

/** One `mail_forward_added` row per new target; the target's domain goes to the structured log. */
export async function logForwardsAdded(c: Ctx, targets: readonly string[], via: string): Promise<void> {
  if (targets.length === 0) return;
  const deps = c.get('deps');
  const userId = c.get('userId');
  const user = await deps.db
    .selectFrom('users')
    .select('username')
    .where('id', '=', userId)
    .executeTakeFirst();
  const ip = clientIp(c);
  for (const t of targets) {
    deps.log.info({ userId, via, domain: targetDomain(t) }, 'mail forward added');
    void logAuthEvent(deps.db, deps.log, FORWARD_EVENT, {
      username: user?.username,
      userId,
      ip,
      success: true,
    });
  }
}
