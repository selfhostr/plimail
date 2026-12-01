// Small helpers the auth-side route modules share.
import { CALDAV_READ_ONLY_CODE, CALDAV_READ_ONLY_TEXT, caldavReadOnly } from '@plimail/calendar';
import type { RouteContract } from '@plimail/contract';
import { SMTP_DISABLED_CODE, SMTP_DISABLED_TEXT, smtpDisabled } from '@plimail/smtp';
import type { Context } from 'hono';
import { z } from 'zod';
import type { AppEnv } from '../env.ts';

export type Ctx = Context<AppEnv>;

/** The routes of a contract array by id, typed. */
export function byId<const T extends readonly RouteContract[]>(
  routes: T,
): { [K in T[number]['id']]: Extract<T[number], { id: K }> } {
  return Object.fromEntries(routes.map((r) => [r.id, r])) as never;
}

/** Any JSON body as an object (`{}` for anything else); the handler checks it field by field. */
export const LooseBody = z
  .unknown()
  .transform(
    (v): Record<string, unknown> =>
      v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {},
  );

/**
 * The contract with its body schema swapped for LooseBody. For routes whose spec fixes the order of
 * checks and the exact 400 messages (and counts a rate limit before reading the body); the contract
 * schema stays what the frontend sends, and responses are still checked against it.
 */
export function loose<const C extends RouteContract>(
  contract: C,
): Omit<C, 'body'> & { body: typeof LooseBody } {
  return { ...contract, body: LooseBody };
}

/** `String(v ?? '')`, as the old backend read optional text fields. */
export function str(v: unknown): string {
  return v === undefined || v === null ? '' : String(v);
}

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * `503 { error, code: "smtp_disabled" }` while sending is switched off (SMTP_DISABLED, the shadow run);
 * null otherwise. Routes that would send call it before anything else (specs/api/mail-send.md,
 * "Sending switched off").
 */
export function sendingOff(c: Context): Response | null {
  if (!smtpDisabled()) return null;
  return c.json({ error: SMTP_DISABLED_TEXT, code: SMTP_DISABLED_CODE }, 503);
}

/**
 * `503 { error, code: "caldav_read_only" }` while calendar writes are switched off (CALDAV_READ_ONLY, the
 * shadow run); null otherwise. Routes that would write to a calendar server call it before anything else,
 * so no local copy diverges from the server (specs/api/calendar.md, "Calendar writes switched off").
 */
export function calendarWritesOff(c: Context): Response | null {
  if (!caldavReadOnly()) return null;
  return c.json({ error: CALDAV_READ_ONLY_TEXT, code: CALDAV_READ_ONLY_CODE }, 503);
}
