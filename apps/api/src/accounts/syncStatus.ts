// The live sync state of an account in the accounts contract (`sync_status`, specs/api/accounts.md#sync-status):
// the last good sync and the last error as a fixed reason code with its fixed English message. Read from the
// engine's in-memory health on every request, so it clears at the next successful sync with the engine's own
// error; never the server's text, which can carry the login or the address.
import { type AccountHealth, type AccountSyncStatus, SYNC_ERROR_MESSAGES } from '@plimail/contract';
import { syncErrorReason } from '@plimail/imap';

/** AccountHealth with what the IMAP and JMAP engines add beyond the frozen contract, when they have it. */
type HealthWithError = AccountHealth & { lastErrorCode?: string | null; lastErrorAt?: string | null };

export function syncStatusOf(health: AccountHealth, storedLastSync: string | null): AccountSyncStatus {
  const h = health as HealthWithError;
  const reason = h.lastError ? syncErrorReason(h.lastErrorCode ?? null, h.lastError) : null;
  return {
    last_success_at: h.lastSyncAt ?? storedLastSync,
    last_error_at: reason ? (h.lastErrorAt ?? null) : null,
    last_error_reason: reason,
    last_error_message: reason ? SYNC_ERROR_MESSAGES[reason] : null,
  };
}
