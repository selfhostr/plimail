// Labelling messages (specs/api/labels.md#labelsapply). The label is stored on the server as an IMAP
// keyword first, and the row's synced flags follow only once the server confirmed it, so the list never
// shows a label the server lacks. A folder whose PERMANENTFLAGS cannot keep a keyword fails `unsupported`:
// nothing is kept in Plimail alone, where other clients and a resync would not see it.
import type { MailLabelApplyResult, MessageRef } from '@plimail/contract';
import type { Database, Logger } from '@plimail/core';
import { sql } from 'kysely';
import type { z } from 'zod';
import type { MailOps } from '../mail/engine.ts';
import { type OwnedMessage, ownedMessages, refOf } from '../mail/store.ts';
import type { LabelRow } from './store.ts';

type Result = z.infer<typeof MailLabelApplyResult>;
type Fail = Result['failed'][number];

const key = (ref: MessageRef) => `${ref.accountId}\u0000${ref.folder}\u0000${ref.uid}`;

/** Message ids to their synced flags. */
export async function flagsOf(db: Database, ids: string[]): Promise<Map<string, string[]>> {
  const { rows } = await sql<{ id: string; flags: unknown }>`
    SELECT id, flags FROM messages WHERE id = ANY(${ids}::uuid[])`.execute(db);
  return new Map(
    rows.map((r) => [
      r.id,
      Array.isArray(r.flags) ? r.flags.filter((f): f is string => typeof f === 'string') : [],
    ]),
  );
}

/** Adds or removes the keywords in the rows' synced flags, without rewriting the flags a sync wrote since. */
async function writeFlags(db: Database, ids: string[], keywords: string[], mode: 'add' | 'remove') {
  if (ids.length === 0) return;
  const without = sql`(CASE WHEN jsonb_typeof(flags) = 'array' THEN flags ELSE '[]'::jsonb END) - ${keywords}::text[]`;
  await sql`UPDATE messages SET flags = ${mode === 'add' ? sql`${without} || to_jsonb(${keywords}::text[])` : without}
    WHERE id = ANY(${ids}::uuid[])`.execute(db);
}

export type ApplyInput = { userId: string; ids: string[]; add: LabelRow[]; remove: LabelRow[] };

/**
 * Adds, then removes. A message can be in both `updated` and `failed` when the addition went through and the
 * removal did not.
 */
export async function applyLabels(
  db: Database,
  ops: MailOps,
  log: Logger,
  input: ApplyInput,
): Promise<Result> {
  const owned = await ownedMessages(db, input.userId, input.ids);
  const live = owned.filter((r) => !r.is_deleted);
  const failed: Fail[] = input.ids
    .filter((id) => !live.some((r) => r.id === id))
    .map((id) => ({ id, reason: 'not_found' as const }));
  const flags = await flagsOf(
    db,
    live.map((r) => r.id),
  );
  const byRef = new Map<string, OwnedMessage>(live.map((r) => [key(refOf(r)), r]));
  const updated = new Set<string>();
  const failedIds = new Set<string>();
  const fail = (refs: MessageRef[], reason: Fail['reason']) => {
    for (const ref of refs) {
      const row = byRef.get(key(ref));
      if (!row || failedIds.has(row.id)) continue;
      failedIds.add(row.id);
      failed.push({ id: row.id, reason });
    }
  };

  const run = async (labels: LabelRow[], mode: 'add' | 'remove') => {
    const keywords = labels.map((l) => l.keyword);
    // A removal only needs a STORE on messages that carry one of the keywords.
    const targets = live.filter(
      (r) => !failedIds.has(r.id) && (mode === 'add' || keywords.some((k) => flags.get(r.id)?.includes(k))),
    );
    if (keywords.length === 0 || targets.length === 0) return;
    const res = await ops.setKeywords(targets.map(refOf), keywords, mode);
    fail(res.unsupported, 'unsupported');
    fail([...res.refused, ...res.gone], 'changed');
    fail(res.failed, 'imap');
    const stored = res.stored.flatMap((ref) => {
      const row = byRef.get(key(ref));
      return row && !failedIds.has(row.id) ? [row.id] : [];
    });
    await writeFlags(db, stored, keywords, mode).catch((err: unknown) =>
      log.warn({ err }, 'label keywords not written to the rows; the next sync reads them'),
    );
    for (const id of stored) updated.add(id);
  };

  await run(input.add, 'add');
  await run(input.remove, 'remove');
  return { ok: true, updated: [...updated], failed };
}
