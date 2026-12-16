// What Réglages > Comptes says of an account's `sync_status`: the last error as a French sentence chosen from
// its fixed reason (never the server's text) and, beside that error, when the last successful sync was.
import type { Account } from '../../app/api.ts';
import { reasonText } from '../../syncstatus/health.ts';
import { ago } from '../kit/strings.ts';
import { a } from './strings.ts';

export type SyncLines = { error: string; success: string };

/** Null when the engine reports no current error, or when the server does not give `sync_status`. */
export function syncLines(status: Account['sync_status'], now = Date.now()): SyncLines | null {
  const why = reasonText(status?.last_error_reason);
  if (!status || !why) return null;
  const success = ago(status.last_success_at, now);
  return {
    error: a.mail.lastError(ago(status.last_error_at, now), why),
    success: success ? a.mail.lastSuccess(success) : a.mail.noSuccess,
  };
}
