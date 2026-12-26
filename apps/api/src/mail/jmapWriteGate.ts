// JMAP accounts are read-only until their actions exist (the JMAP plan, lot 8). A request that would
// write to the mailbox of a JMAP account is refused here, before its handler runs: nothing is written to the
// database first (flags are written there before the server, I8) and nothing reaches any server, so no
// partial effect is left behind. The engine refuses the same writes too (JmapReadOnlyError), as a backstop.
//
// Each route below names where its accounts are: message row ids, account ids or conversations. A route that
// is not listed is not a write to a mailbox (database-only actions such as categories, pins or mutes).
// `rules.run` is not either: it runs in the background, account by account, and the engine refuses the rules
// of a JMAP account there (that account's run fails, the others go on).
import type { Database } from '@plimail/core';
import { JMAP_READ_ONLY_TEXT } from '@plimail/jmap';
import { sql } from 'kysely';

type Input = { params: unknown; query: unknown; body: unknown };
type Targets = { messages?: unknown[]; accounts?: unknown[]; threads?: unknown[] };

const field = (v: unknown, key: string): unknown =>
  v && typeof v === 'object' ? (v as Record<string, unknown>)[key] : undefined;
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v]);

const byMessageParam = (i: Input): Targets => ({ messages: [field(i.params, 'id')] });
const byMessageIds = (i: Input): Targets => ({ messages: list(field(i.body, 'ids')) });
const byAccountParam = (i: Input): Targets => ({ accounts: [field(i.params, 'accountId')] });
const byAccountBody = (i: Input): Targets => ({ accounts: [field(i.body, 'accountId')] });
const byThreads = (i: Input): Targets => ({ threads: list(field(i.body, 'threads')) });

/** The routes that write to a mailbox, and where their accounts are. */
export const JMAP_WRITE_ROUTES: Readonly<Record<string, (i: Input) => Targets>> = {
  'mail.setRead': byMessageParam,
  'mail.setStar': byMessageParam,
  'mail.bulkRead': byMessageIds,
  'mail.bulkStar': byMessageIds,
  'mail.markAllRead': byAccountBody,
  'mail.deleteMessage': byMessageParam,
  'mail.bulkDelete': byMessageIds,
  'mail.bulkMove': byMessageIds,
  // both ends: the source messages and the target account
  'mail.bulkMoveToAccount': (i) => ({
    messages: list(field(i.body, 'ids')),
    accounts: [field(i.body, 'accountId')],
  }),
  'mail.bulkArchive': byMessageIds,
  'mail.archiveThreads': byThreads,
  'mail.trashThreads': byThreads,
  'mail.moveThreads': byThreads,
  'mail.copyMessage': byMessageParam,
  'mail.markSpam': byMessageParam,
  'mail.markHam': byMessageParam,
  'mail.snooze': byMessageParam,
  'mail.changeSnooze': byMessageParam,
  'mail.unsnooze': byMessageParam,
  'mail.createFolder': byAccountBody,
  'mail.deleteFolder': byAccountBody,
  'mail.renameFolder': byAccountBody,
  'mail.moveFolder': byAccountBody,
  'mail.emptyFolder': byAccountBody,
  'mail.unsubscribe': byMessageParam,
  'mail.unsubscribeDone': byMessageParam,
  'labels.apply': byMessageIds,
  'promotions.setMode': byAccountParam,
  'promotions.fileRecent': byAccountParam,
  'promotions.putBack': byAccountParam,
  'promotions.notPromotion': byMessageParam,
  'promotions.undoNotPromotion': byMessageParam,
  'mailSend.send': byAccountBody,
  'mailSend.sendReaction': (i) => ({ messages: [field(i.body, 'messageId')] }),
  'mailSend.answerReadReceipt': byMessageParam,
  'mailSend.saveDraft': byAccountBody,
  'mailSend.deleteDraft': (i) => ({ accounts: [field(i.query, 'accountId')] }),
  'mailSend.createScheduled': byAccountBody,
  'mailTransfer.import': byAccountBody,
};

const ids = (values: unknown[] | undefined): string[] =>
  (values ?? []).filter((v): v is string => typeof v === 'string' && /^[0-9a-f-]{36}$/i.test(v));

/** Whether the request names a JMAP account of the user (never one of another user: ownership is the route's). */
export async function touchesJmapAccount(db: Database, userId: string, t: Targets): Promise<boolean> {
  const accounts = ids(t.accounts);
  const messages = ids(t.messages);
  const threads = (t.threads ?? []).flatMap((x) => {
    const threadId = field(x, 'threadId');
    const folder = field(x, 'folder');
    const accountId = field(x, 'accountId');
    if (typeof threadId !== 'string' || typeof folder !== 'string') return [];
    // An account id that is not a uuid names no account: the route refuses it, nothing to look up here.
    if (accountId != null && ids([accountId]).length === 0) return [];
    return [{ threadId, folder, accountId: typeof accountId === 'string' ? accountId : '' }];
  });
  if (accounts.length > 0) {
    const { rows } = await sql<{ n: string }>`
      SELECT count(*) AS n FROM email_accounts WHERE user_id = ${userId}::uuid AND protocol = 'jmap'
        AND id = ANY(${accounts}::uuid[])`.execute(db);
    if (Number(rows[0]?.n ?? 0) > 0) return true;
  }
  if (messages.length > 0) {
    const { rows } = await sql<{ n: string }>`
      SELECT count(*) AS n FROM messages m JOIN email_accounts a ON a.id = m.account_id
      WHERE a.user_id = ${userId}::uuid AND a.protocol = 'jmap' AND m.id = ANY(${messages}::uuid[])`.execute(
      db,
    );
    if (Number(rows[0]?.n ?? 0) > 0) return true;
  }
  if (threads.length > 0) {
    // A conversation with an account is that account's only; without one (the unified inbox) it is looked up
    // in every account of the user, and any JMAP one counts. One query for the whole batch.
    const { rows } = await sql<{ n: string }>`
      SELECT count(*) AS n
      FROM unnest(${threads.map((x) => x.threadId)}::text[], ${threads.map((x) => x.folder)}::text[],
                  ${threads.map((x) => x.accountId)}::text[]) AS t(thread_id, folder, account_id)
      JOIN messages m ON m.thread_id = t.thread_id AND m.folder = t.folder
      JOIN email_accounts a ON a.id = m.account_id
      WHERE a.user_id = ${userId}::uuid AND a.protocol = 'jmap'
        AND (t.account_id = '' OR m.account_id = t.account_id::uuid)`.execute(db);
    if (Number(rows[0]?.n ?? 0) > 0) return true;
  }
  return false;
}

/** The 400 answer for a write to a JMAP account, or null when the request may go on. */
export async function jmapWriteRefusal(
  db: Database | undefined,
  userId: string | undefined,
  routeId: string,
  input: Input,
): Promise<{ error: string } | null> {
  const targets = JMAP_WRITE_ROUTES[routeId];
  if (!targets || !db || !userId) return null;
  return (await touchesJmapAccount(db, userId, targets(input))) ? { error: JMAP_READ_ONLY_TEXT } : null;
}
