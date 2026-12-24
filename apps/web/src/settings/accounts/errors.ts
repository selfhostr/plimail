import { ApiError } from '@plimail/client';
import { a } from './strings.ts';

/** The French text of a sync error code; an unknown code reads as `connection`, as the contract says. */
export function codeText(code: string | null | undefined): string {
  return a.codes[code ?? 'connection'] ?? a.codes.connection ?? '';
}

/** The server's words when they are about encryption, in the reader's language and saying who can change it. */
export function encryptionText(raw: string): string | null {
  if (/must enable "Allow insecure TLS"/.test(raw)) return a.codes.insecure_off ?? null;
  return /offers no encryption|upgrading connection with STARTTLS/i.test(raw)
    ? (a.codes.no_encryption ?? null)
    : null;
}

export function statusOf(err: unknown): number | null {
  return err instanceof ApiError ? err.status : null;
}

export function codeOf(err: unknown): string | undefined {
  return err instanceof ApiError ? err.code : undefined;
}
