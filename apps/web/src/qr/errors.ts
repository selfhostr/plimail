import { ApiError } from '@plimail/client';
import { qr } from './strings.ts';

/** The server has no QR sign-in routes (yet): nothing to show but "Bientôt disponible". */
export function isUnavailable(err: unknown): boolean {
  return err instanceof ApiError && (err.status === 404 || err.status === 405);
}

/** Why a new pairing could not be created, in words. */
export function createError(err: unknown): string {
  if (!(err instanceof ApiError)) return qr.errors.other;
  if (err.code === 'wrong_password') return qr.errors.wrongPassword;
  if (err.code === 'reauth_required') return qr.errors.reauth;
  if (err.code === 'no_password') return qr.errors.noPassword;
  if (err.status === 423) return qr.errors.locked;
  if (err.status === 429) return qr.errors.rate;
  if (err.status === 503) return qr.errors.busy;
  if (err.status === 403 && err.code === 'mfa_required') return qr.errors.mfa;
  if (err.status === 409) return qr.errors.devices;
  return qr.errors.other;
}

export const statusOf = (err: unknown): number | undefined =>
  err instanceof ApiError ? err.status : undefined;
export const codeOf = (err: unknown): string | undefined => (err instanceof ApiError ? err.code : undefined);
