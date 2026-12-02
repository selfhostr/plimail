import { ApiError } from '@plimail/client';
import { a } from './strings.ts';

/** The French text of a sync error code; an unknown code reads as `connection`, as the contract says. */
export function codeText(code: string | null | undefined): string {
  return a.codes[code ?? 'connection'] ?? a.codes.connection ?? '';
}

export function statusOf(err: unknown): number | null {
  return err instanceof ApiError ? err.status : null;
}

export function codeOf(err: unknown): string | undefined {
  return err instanceof ApiError ? err.code : undefined;
}
