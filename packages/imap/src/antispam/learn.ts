import type { Database } from '@plimail/core';
import { sql } from 'kysely';
import { loadFolderRoles } from '../sync/exec/folderList.ts';
import { spamTokens } from './features.ts';
import { createSpamStore, exampleKey, type SpamLabel, type SpamRow } from './store.ts';

/**
 * The message a spam or "not spam" mark is about, read before the mark moves it (a move whose new UID is not
 * known drops the row). Null when it is not the user's.
 */
export function markedMessage(db: Database, userId: string, rowId: string): Promise<SpamRow | null> {
  return createSpamStore(db).ownedRow(userId, rowId);
}

export type MarkLearned = {
  /** `unchanged`: the message was already an example of this kind. */
  result: 'added' | 'relabelled' | 'unchanged';
  /** "Not spam": the filter's moves of this message now marked undone in the journal. */
  overturned: number;
};

/** A user's mark trains the filter: only marks and folder examples ever do, never the filter's own verdicts. */
export async function learnFromMark(
  db: Database,
  userId: string,
  row: SpamRow,
  label: SpamLabel,
): Promise<MarkLearned> {
  const store = createSpamStore(db);
  const result = await store.learn(
    userId,
    exampleKey(row),
    label,
    'mark',
    spamTokens(row.message),
    row.message.fromEmail.trim().toLowerCase() || null,
  );
  const overturned = label === 'ham' ? await store.overturn(userId, row) : 0;
  return { result, overturned };
}

/** Examples taken of each kind, at most, by one `learnFromFolders`. */
export const FOLDER_EXAMPLES = 500;
/** Inbox mail at least this old counts as wanted: the user had the time to mark it as spam. */
export const HAM_AGE_DAYS = 3;

/**
 * Seeds the model from what the user already sorted: the newest mail of each Junk folder as spam, the newest
 * INBOX mail older than HAM_AGE_DAYS as ham. A message the user marked keeps its mark. Returns what was added.
 */
export async function learnFromFolders(
  db: Database,
  userId: string,
  limit = FOLDER_EXAMPLES,
): Promise<{ spam: number; ham: number }> {
  const store = createSpamStore(db);
  const accounts = await db
    .selectFrom('email_accounts')
    .select(['id', 'email_address'])
    .where('user_id', '=', userId)
    .execute();
  const spam: SpamRow[] = [];
  const ham: SpamRow[] = [];
  for (const a of accounts) {
    const roles = await loadFolderRoles(db, a.id);
    if (roles.spam) spam.push(...(await store.folderRows(a.id, a.email_address, roles.spam, limit, null)));
    ham.push(...(await store.folderRows(a.id, a.email_address, 'INBOX', limit, HAM_AGE_DAYS)));
  }
  const newest = (rows: SpamRow[]) =>
    rows.sort((x, y) => (y.date?.getTime() ?? 0) - (x.date?.getTime() ?? 0)).slice(0, limit);
  const added = { spam: 0, ham: 0 };
  for (const [label, rows] of [
    ['spam', newest(spam)],
    ['ham', newest(ham)],
  ] as const) {
    for (const row of rows) {
      const r = await store.learn(
        userId,
        exampleKey(row),
        label,
        'folder',
        spamTokens(row.message),
        row.message.fromEmail.trim().toLowerCase() || null,
      );
      if (r !== 'unchanged') added[label]++;
    }
  }
  return added;
}

/** What the settings show of the model. */
export async function modelSummary(
  db: Database,
  userId: string,
): Promise<{ spamExamples: number; hamExamples: number; lastLearnedAt: Date | null }> {
  const store = createSpamStore(db);
  const [examples, last] = await Promise.all([
    store.examples(userId),
    db
      .withTables<{ spam_training: { user_id: string; updated_at: Date } }>()
      .selectFrom('spam_training')
      .select(sql<Date | null>`max(updated_at)`.as('at'))
      .where('user_id', '=', userId)
      .executeTakeFirst(),
  ]);
  return {
    spamExamples: examples.spam,
    hamExamples: examples.ham,
    lastLearnedAt: last?.at ? new Date(last.at) : null,
  };
}
