// The restore calls of the administration. They send the archive as the raw body and read an ndjson answer,
// which `api.call` (JSON in, JSON out) does not do, so they use `fetch` directly, with the same headers.
import { ApiError } from '@plimail/client';
import { BackupRestorePlan, BackupRestoreResult } from '@plimail/contract';
import type { z } from 'zod';

export type RestorePlan = z.infer<typeof BackupRestorePlan>;
export type RestoreResult = z.infer<typeof BackupRestoreResult>;

function request(file: File, passphrase: string, query: Record<string, string>): Promise<Response> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/gzip',
    'X-Requested-With': 'Plimail',
    Accept: 'application/json, application/x-ndjson',
  };
  if (passphrase) headers['X-Backup-Passphrase'] = encodeURIComponent(passphrase);
  return fetch(`/api/admin/backup/restore?${new URLSearchParams({ mode: 'replace', ...query })}`, {
    method: 'POST',
    headers,
    body: file,
    credentials: 'same-origin',
  });
}

async function failure(res: Response): Promise<ApiError> {
  const body: unknown = await res.json().catch(() => undefined);
  return new ApiError('admin.backupRestore', res.status, body);
}

/** Dry run: every check, nothing written. */
export async function planRestore(file: File, passphrase: string): Promise<RestorePlan> {
  const res = await request(file, passphrase, { dryRun: '1' });
  if (!res.ok) throw await failure(res);
  return BackupRestorePlan.parse(await res.json());
}

/** Whether the server itself answered that it refused or gave up: nothing was changed then. A proxy's own page is not that. */
export const isRefusal = (err: unknown): boolean =>
  err instanceof ApiError && typeof (err.body as { error?: unknown } | null | undefined)?.error === 'string';

/**
 * The execution, for the plan the dry run returned. Progress lines come as they are written; the last line
 * is the result. An `{ error }` line means the restore rolled back and nothing changed.
 */
export async function executeRestore(
  file: File,
  passphrase: string,
  plan: Pick<RestorePlan, 'planHash' | 'needsWipeConfirm'>,
  onProgress: (kind: string, rows: number) => void,
): Promise<RestoreResult> {
  const res = await request(file, passphrase, {
    planHash: plan.planHash,
    ...(plan.needsWipeConfirm ? { confirm: 'wipe' } : {}),
  });
  if (!res.ok) throw await failure(res);
  const reader = res.body?.getReader();
  if (!reader) throw new Error('The answer to the restore is incomplete.');
  const decoder = new TextDecoder();
  let pending = '';
  let result: RestoreResult | null = null;
  const line = (text: string) => {
    if (!text.trim()) return;
    const row = JSON.parse(text) as Record<string, unknown>;
    if (typeof row.error === 'string') throw new ApiError('admin.backupRestore', 500, row);
    if (row.ok === true) result = BackupRestoreResult.parse(row);
    else if (typeof row.kind === 'string' && typeof row.rows === 'number') onProgress(row.kind, row.rows);
  };
  for (;;) {
    const { done, value } = await reader.read();
    if (value) pending += decoder.decode(value, { stream: !done });
    const lines = pending.split('\n');
    pending = lines.pop() ?? '';
    for (const l of lines) line(l);
    if (done) break;
  }
  line(pending);
  // Cut short: nobody can tell here whether the restore was made, so this is not a refusal.
  if (!result) throw new Error('The answer to the restore is incomplete.');
  return result;
}
