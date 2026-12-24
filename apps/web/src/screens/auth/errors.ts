// The error a sign-in form shows, from the status the route answered (specs/api/auth.md). The server's
// English text is never shown, and never logged here: it can echo what was typed.
import { ApiError, isSwitchedOff, NetworkError } from '@plimail/client';
import { a } from './strings.ts';

export type FormError = {
  message: string /** The second step is over: go back to the password. */;
  restart?: boolean;
};

function status(err: unknown): number | null {
  return err instanceof ApiError ? err.status : null;
}

/** Statuses every sign-in route shares. */
function common(err: unknown): string {
  if (err instanceof NetworkError) return a.errors.server;
  if (status(err) === 429) return a.errors.tooMany;
  return a.errors.server;
}

export function loginError(err: unknown): FormError {
  switch (status(err)) {
    case 400:
    case 401:
      return { message: a.errors.credentials };
    case 403:
      return { message: a.login.passwordOff };
    default:
      return { message: common(err) };
  }
}

/**
 * The second factor (TOTP, e-mail code, forced enrollment). A 400 that says the pending sign-in is gone
 * or timed out sends the user back to the password; the routes give no code for it, only the text.
 */
export function secondFactorError(err: unknown, kind: 'totp' | 'email' | 'enroll'): FormError {
  const s = status(err);
  if (s === 429) return { message: a.errors.tooManyCodes, restart: true };
  if (s === 401) return { message: kind === 'email' ? a.errors.emailCode : a.errors.code };
  if (s === 400) {
    const text = err instanceof Error ? err.message : '';
    if (/pending|timed out|expired\. please log in|log in again/i.test(text)) {
      return { message: a.errors.timedOut, restart: true };
    }
    if (kind === 'enroll' && /invalid code/i.test(text)) return { message: a.errors.code };
    if (/code required/i.test(text)) return { message: a.errors.required };
    return { message: a.errors.timedOut, restart: true };
  }
  return { message: common(err) };
}

export function resendError(err: unknown): string {
  const s = status(err);
  if (s === 429) return a.errors.resendWait;
  if (isSwitchedOff(err)) return a.errors.smtpOff;
  return common(err);
}

export function registerError(err: unknown): string {
  const s = status(err);
  const text = err instanceof Error ? err.message : '';
  if (s === 409) return a.errors.usernameTaken;
  if (err instanceof ApiError && err.code === 'setup_code_required') return a.register.setupNeeded;
  if (err instanceof ApiError && err.code === 'setup_code_wrong') return a.register.setupWrong;
  if (s === 403) return /invite/i.test(text) ? a.register.badInvite : a.errors.registerClosed;
  if (s === 400) {
    if (/at least/i.test(text)) return a.errors.passwordShort;
    if (/at most/i.test(text)) return a.errors.passwordLong;
    if (/username/i.test(text)) return a.errors.usernameInvalid;
    return a.errors.required;
  }
  return common(err);
}

export function forgotError(err: unknown): string {
  const s = status(err);
  if (s === 400) return a.errors.email;
  if (s === 403) return a.login.passwordOff;
  if (isSwitchedOff(err)) return a.errors.smtpOff;
  return common(err);
}

export function resetError(err: unknown): string {
  const s = status(err);
  const text = err instanceof Error ? err.message : '';
  if (s === 400) {
    if (/at least/i.test(text)) return a.errors.passwordShort;
    if (/at most/i.test(text)) return a.errors.passwordLong;
    return a.errors.resetLink;
  }
  return common(err);
}

/** `null` when the user dismissed the browser's passkey dialog: nothing to say. */
export function passkeyError(err: unknown): string | null {
  if (err instanceof DOMException) {
    return err.name === 'NotAllowedError' || err.name === 'AbortError' ? null : a.errors.passkeyRefused;
  }
  const s = status(err);
  if (s === 401) return a.errors.passkeyRefused;
  if (s === 400)
    return err instanceof ApiError && err.code === 'challenge'
      ? a.errors.passkeyExpired
      : a.errors.passkeyRefused;
  if (s === 409) return a.errors.passkeyUnavailable;
  if (s === 403) return a.login.passwordOff;
  return common(err);
}

/** Checked before sending, with the server's policy: 8 characters, 72 bytes in UTF-8. */
export function passwordProblem(password: string, confirm: string): string | null {
  if (password.length < 8) return a.errors.passwordShort;
  if (new TextEncoder().encode(password).length > 72) return a.errors.passwordLong;
  if (password !== confirm) return a.errors.passwordMismatch;
  return null;
}
