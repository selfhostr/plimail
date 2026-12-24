// The fresh confirmation of who is there (« confirm it is you »), kept in the browser session for five minutes. It
// is given by the password or the two-factor code (`admin.backupConfirm`) or by a passkey (`passkeys.confirmVerify`).
// Every administrator route that would lead to a backup asks for it (`unconfirmedAdmin`): backups, restores, the
// accounts of another person, passwords, administrators, recovery addresses, the server that carries reset links. So
// does what cannot be taken back or lowers the guard for everyone: deleting a user, ending their sign-ins (their
// passkeys go too), removing the system email, the settings of sign-in and of connections.
import type { Context } from 'hono';
import type { AppEnv } from '../env.ts';

export const ADMIN_CONFIRMATION_MS = 5 * 60 * 1000;
/** `gen`: the `lockGen` of the session (session.ts) it was given under. An unlock moves it, which ends the confirmation. */
export type AdminConfirmation = { userId: string; until: number; gen?: number };

const genOf = (c: Context<AppEnv>): number => c.get('session').data.lockGen ?? 0;

const REAUTH = { error: 'Confirm your identity first', code: 'reauth_required' } as const;
const BROWSER_ONLY = { error: 'Only in a browser', code: 'browser_only' } as const;

/** Until when the confirmation of this session counts, or null when there is none for this user any more. */
export function adminConfirmedUntil(c: Context<AppEnv>, now: number): number | null {
  const conf = c.get('session').data.backupConfirmation as AdminConfirmation | undefined;
  // A confirmation still being checked while the screen was locked is saved after the lock: it is of the time before.
  const held = conf && conf.userId === c.get('userId') && (conf.gen ?? 0) === genOf(c);
  return held && conf.until > now ? conf.until : null;
}

/** Records in this session that its user has just confirmed who they are; returns until when it counts. */
export function confirmIdentity(c: Context<AppEnv>, now: number): number {
  const until = now + ADMIN_CONFIRMATION_MS;
  c.get('session').data.backupConfirmation = {
    userId: c.get('userId'),
    until,
    gen: genOf(c),
  } satisfies AdminConfirmation;
  return until;
}

/** The 403 of a route that needs the confirmation, or null when this session holds one. */
export function unconfirmedAdmin(c: Context<AppEnv>): Response | null {
  // The session of a device token is never stored: an app has no confirmation of its own.
  if (c.get('session').deviceId) return c.json(BROWSER_ONLY, 403);
  return adminConfirmedUntil(c, c.get('deps').auth.now()) === null ? c.json(REAUTH, 403) : null;
}
