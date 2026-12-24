import { isSwitchedOff } from '@plimail/client';
import { codeOf, statusOf } from './errors.ts';
import { sec } from './strings.ts';

const e = sec.address.errors;

/** A calm sentence for each way `auth.updateRecoveryEmail` can answer. */
export function recoveryError(err: unknown): string {
  const code = codeOf(err);
  const status = statusOf(err);
  if (code === 'wrong_password') return e.wrong_password;
  if (code === 'reauth_required') return e.reauth_required;
  if (code === 'no_password') return e.no_password;
  if (isSwitchedOff(err)) return e.smtp_disabled;
  // The password's own budget has a code; the budget of links (5 an hour) has none.
  if (code === 'rate_limited') return e.rate_limited;
  if (status === 429) return e.too_many_links;
  if (status === 409) return e.taken;
  if (status === 400) return e.invalid;
  if (status === 500) return e.send_failed;
  return e.other;
}

/** Looks like `a@b.c`: the server decides; this only keeps the button off for an empty or obviously partial entry. */
export function looksLikeAddress(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());
}
