import { ApiError } from '@plimail/client';

/** The route answered 404: this server does not have it. */
export function isMissing(err: unknown): boolean {
  return err instanceof ApiError && err.status === 404;
}

export function statusOf(err: unknown): number | undefined {
  return err instanceof ApiError ? err.status : undefined;
}

export function codeOf(err: unknown): string | undefined {
  return err instanceof ApiError ? err.code : undefined;
}

/** `reauth` of the passkey routes: set when the password given was refused. */
export function isReauth(err: unknown): boolean {
  return err instanceof ApiError && typeof (err.body as { reauth?: unknown } | null)?.reauth === 'string';
}
