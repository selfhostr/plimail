// Where a mail account's stored password may be sent as a DAV password (calendar and address book routes):
// - `yes`: its own IMAP or SMTP host, an origin `dav.discover` confirmed for this user and account a short while
//   ago (services.ts), or the CalDAV URL its address publishes in an autoconfig document;
// - `confirm`: an SRV target outside the mail domain, whether `dav.discover` suggested it or autodiscovery read
//   it from `_caldavs._tcp`. Without DNSSEC an SRV answer may be spoofed (RFC 6764 section 8), so the request
//   must carry the mail password typed again (`confirmPassword`), checked here against the stored one;
// - `no`: anywhere else. Else a session alone could send the password anywhere.
import { createHash, timingSafeEqual } from 'node:crypto';
import { splitAddress } from '../accounts/autodiscover.ts';
import { logAuthEvent } from '../auth/events.ts';
import type { OwnedMailAccount } from '../calendar/store.ts';
import type { AppDeps } from '../env.ts';
import { davDiscoveryOf } from './services.ts';

export type MailPasswordVerdict = 'yes' | 'confirm' | 'no';

/** Typed confirmations a user may send per minute (each one is a guess at the mail password). */
export const CONFIRMATIONS_PER_MINUTE = 5;

/** Wrong typed confirmations a user may make per day, on top of the per-minute limit. */
export const CONFIRMATION_FAILURES_PER_DAY = 20;
const DAY_MS = 24 * 60 * 60 * 1000;

const norm = (h: string) => h.trim().toLowerCase().replace(/\.+$/, '');

export async function mailPasswordMayGoTo(
  deps: AppDeps,
  who: { userId: string; mailAccountId: string },
  mail: OwnedMailAccount,
  serverUrl: string,
  allowPrivate: boolean,
): Promise<MailPasswordVerdict> {
  let target: URL;
  try {
    target = new URL(serverUrl);
  } catch {
    return 'no';
  }
  const host = norm(target.hostname);
  const ownHosts = [mail.imap_host, mail.smtp_host].filter((h): h is string => !!h).map(norm);
  if (ownHosts.includes(host)) return 'yes';
  const found = davDiscoveryOf(deps).found.status(who.userId, who.mailAccountId, serverUrl);
  if (found === 'confirmed') return 'yes';
  if (found === 'suggested') return 'confirm';
  const hint = await deps.calendar.caldavUrlFor?.(mail.email_address, { allowPrivate }).catch(() => null);
  if (!hint) return 'no';
  const { url, fromSrv } = typeof hint === 'string' ? { url: hint, fromSrv: false } : hint;
  try {
    if (new URL(url).host !== target.host) return 'no';
  } catch {
    return 'no';
  }
  if (!fromSrv) return 'yes';
  const domain = splitAddress(mail.email_address)?.domain;
  const inDomain = !!domain && (host === domain || host.endsWith(`.${domain}`));
  return inDomain ? 'yes' : 'confirm';
}

/** Whether `typed` is the stored password, in constant time. */
export function samePassword(stored: string, typed: string): boolean {
  const a = createHash('sha256').update(stored, 'utf8').digest();
  const b = createHash('sha256').update(typed, 'utf8').digest();
  return timingSafeEqual(a, b);
}

/**
 * The 400 body when a `confirm` verdict is not met, or null to go ahead. `confirmPassword` is never sent
 * anywhere: it is compared with the stored password, which is what goes to the server. Rate limited.
 */
export function confirmationRefusal(
  deps: AppDeps,
  userId: string,
  storedPassword: string,
  confirmPassword: string | undefined,
  host: string,
): { error: string; code: 'mail_password_confirm' } | { error: string; status: 429 } | null {
  if (!confirmPassword) {
    return {
      error: `${host} is named by the domain's DNS only: type the mail account's password to confirm it`,
      code: 'mail_password_confirm',
    };
  }
  const rate = deps.mailAccounts.rateLimiter.consume(
    `mail-password-confirm:${userId}`,
    CONFIRMATIONS_PER_MINUTE,
    60_000,
  );
  if (rate.limited) return { error: 'Too many attempts, try again in a minute', status: 429 };
  const dayKey = `mail-password-confirm-day:${userId}`;
  if (deps.mailAccounts.rateLimiter.full(dayKey, CONFIRMATION_FAILURES_PER_DAY)) {
    return { error: 'Too many attempts, try again tomorrow', status: 429 };
  }
  if (!samePassword(storedPassword, confirmPassword)) {
    deps.mailAccounts.rateLimiter.consume(dayKey, CONFIRMATION_FAILURES_PER_DAY, DAY_MS);
    void logAuthEvent(deps.db, deps.log, 'mail_password_confirm_failed', { userId, success: false });
    return { error: "This is not the mail account's password", code: 'mail_password_confirm' };
  }
  return null;
}

export type GateRefusal = { status: 400 | 429; body: { error: string; code?: string } };

export const MAIL_PASSWORD_HOST_ERROR =
  "The mail account's password is only sent to its own servers; type the password for this one";

/**
 * The whole check before a mail account's stored password goes to `serverUrl`: null to go ahead, else the
 * answer. `verdict` lets a caller treat `no` its own way (addAccountFromMail falls back to the mail hosts).
 */
export async function mailPasswordGate(
  deps: AppDeps,
  who: { userId: string; mailAccountId: string },
  mail: OwnedMailAccount,
  serverUrl: string,
  opts: { allowPrivate: boolean; storedPassword: string; confirmPassword: string | undefined },
): Promise<{ verdict: MailPasswordVerdict; refusal: GateRefusal | null }> {
  const verdict = await mailPasswordMayGoTo(deps, who, mail, serverUrl, opts.allowPrivate);
  if (verdict === 'yes') return { verdict, refusal: null };
  if (verdict === 'no') {
    return {
      verdict,
      refusal: { status: 400, body: { error: MAIL_PASSWORD_HOST_ERROR, code: 'mail_password_host' } },
    };
  }
  const refused = confirmationRefusal(
    deps,
    who.userId,
    opts.storedPassword,
    opts.confirmPassword,
    new URL(serverUrl).host,
  );
  if (!refused) return { verdict, refusal: null };
  if ('status' in refused) return { verdict, refusal: { status: 429, body: { error: refused.error } } };
  return { verdict, refusal: { status: 400, body: refused } };
}
