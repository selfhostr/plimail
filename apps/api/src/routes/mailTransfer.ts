// mailTransfer.export, mailTransfer.check and mailTransfer.import (specs/api/mail-transfer.md). The export
// streams one folder as an .mbox file, read from the mail server one message at a time. The import appends
// an .mbox file the browser reads to one folder of one of the user's accounts, batch by batch. Never twice:
// before each APPEND the folder is searched on the mail server for the message's Message-ID (the cache is not
// proof), and a message without one gets a Message-ID made from its bytes, so a retry finds it too. Nothing
// is ever deleted or moved on the server.
import { type MailTransferFailure, mailTransferRoutes } from '@plimail/contract';
import type { Context } from 'hono';
import type { AppEnv } from '../env.ts';
import { contentDisposition, withTimeout } from '../mail/body.ts';
import { ownedAccount } from '../mail/store.ts';
import { exportFileName, mboxEntry } from '../mailTransfer/mbox.ts';
import { normalizeId, prepareMessage } from '../mailTransfer/message.ts';
import type { Api } from '../route.ts';
import { byId } from './helpers.ts';

const R = byId(mailTransferRoutes);

/** `mailTransfer.check` calls a user may make in a minute (500 Message-IDs each: 150 000 a minute). */
export const MAIL_TRANSFER_CHECKS_PER_MINUTE = 300;
/** `mailTransfer.import` batches a user may send in a minute. */
export const MAIL_TRANSFER_IMPORTS_PER_MINUTE = 300;
/** `mailTransfer.import` batches of one user handled at once (each holds up to 35 MB in memory). */
export const MAIL_TRANSFER_IMPORTS_IN_FLIGHT = 2;
/** Mail server errors in a row after which the rest of the batch is not tried. */
export const MAIL_TRANSFER_ERRORS_IN_A_ROW = 3;

/** Folder exports a user may start in an hour, and at once. */
export const MAIL_EXPORTS_PER_HOUR = 20;
export const MAIL_EXPORTS_IN_FLIGHT = 1;
/** How long the folder sync before an export, and the read of one message, may take. */
export const MAIL_EXPORT_SYNC_TIMEOUT_MS = 120_000;
export const MAIL_EXPORT_FETCH_TIMEOUT_MS = 60_000;

/** The ref no longer names the message (expunged or replaced since the sync): left out of the file. */
const gone = (err: unknown) =>
  err instanceof Error && (err.name === 'NotFoundError' || err.name === 'MessageMismatchError');

type Outcome = {
  index: number;
  status: 'imported' | 'skipped' | 'failed';
  error?: string;
  code?: MailTransferFailure;
};

const CHECK_FAILED = 'Could not search the folder for this message on the mail server; it was not added';
const APPEND_FAILED = 'The mail server did not store the message';
const NOT_TRIED = 'Not tried after repeated mail server errors; try again later';

function limited(
  c: Context<AppEnv>,
  key: string,
  max: number,
  windowMs = 60_000,
  error = 'Too many import requests, try again in a minute',
): Response | null {
  const rate = c.get('deps').mailAccounts.rateLimiter.consume(key, max, windowMs);
  if (!rate.limited) return null;
  c.header('Retry-After', String(Math.max(1, Math.ceil(rate.resetMs / 1000))));
  return c.json({ error }, 429);
}

/** Runs `fn` alone for `key`: two batches into the same folder never search and append interleaved. */
class KeyedLock {
  private readonly tails = new Map<string, Promise<void>>();

  async run<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const before = this.tails.get(key) ?? Promise.resolve();
    let release = () => {};
    const mine = new Promise<void>((r) => {
      release = r;
    });
    const tail = before.then(() => mine);
    this.tails.set(key, tail);
    await before;
    try {
      return await fn();
    } finally {
      release();
      if (this.tails.get(key) === tail) this.tails.delete(key);
    }
  }
}

export function registerMailTransferRoutes(api: Api): void {
  const { db, engine, log } = api.deps;
  const locks = new KeyedLock();
  const inFlight = new Map<string, number>();

  /** The account is the user's and the folder one of its selectable folders; else the 404 to answer. */
  async function target(c: Context<AppEnv>, accountId: string, folder: string): Promise<Response | null> {
    if (!(await ownedAccount(db, c.get('userId'), accountId)))
      return c.json({ error: 'Account not found' }, 404);
    const row = await db
      .selectFrom('folders')
      .select('no_select')
      .where('account_id', '=', accountId)
      .where('path', '=', folder)
      .executeTakeFirst();
    if (!row || row.no_select) return c.json({ error: 'Folder not found' }, 404);
    return null;
  }

  const exporting = new Set<string>();

  api.route(R['mailTransfer.export'], async (c, { query }) => {
    // The old front opened it as a plain navigation, which the CSRF header cannot guard: a page of another
    // site must not make the server read a whole mailbox.
    if (['cross-site', 'same-site'].includes(c.req.header('sec-fetch-site') ?? ''))
      return c.json({ error: 'Cross-site request refused' }, 403);
    const userId = c.get('userId');
    const { accountId, folder } = query;
    const missing = await target(c, accountId, folder);
    if (missing) return missing;
    if (exporting.has(userId))
      return c.json({ error: 'An export is already running, wait for it to finish' }, 429);
    const refused = limited(
      c,
      `mailTransfer.export:${userId}`,
      MAIL_EXPORTS_PER_HOUR,
      60 * 60_000,
      'Too many exports, try again later',
    );
    if (refused) return refused;
    exporting.add(userId);
    let held = true;
    const release = () => {
      if (held) exporting.delete(userId);
      held = false;
    };
    try {
      // The rows are a cache: the folder is pulled from the server first, so the file holds what the server
      // holds now, not what the last tick saw. A failed sync fails the export rather than ship a short file.
      try {
        await withTimeout(engine.syncFolder(accountId, folder), MAIL_EXPORT_SYNC_TIMEOUT_MS);
      } catch (err) {
        log.warn({ err, accountId }, 'mail export: the folder sync failed, nothing exported');
        release();
        return c.json({ error: 'Could not read the folder on the mail server, try again later' }, 502);
      }
      const box = await db
        .selectFrom('folders')
        .select('uid_validity')
        .where('account_id', '=', accountId)
        .where('path', '=', folder)
        .executeTakeFirst();
      const rows = await db
        .selectFrom('messages')
        .select(['uid', 'message_id', 'date', 'is_read', 'is_starred', 'flags'])
        .where('account_id', '=', accountId)
        .where('folder', '=', folder)
        .where('is_deleted', '=', false)
        .orderBy('uid')
        .execute();
      if (rows.length === 0) {
        release();
        return c.json({ error: 'The folder has no messages' }, 404);
      }
      const uidValidity = box?.uid_validity == null ? {} : { uidValidity: Number(box.uid_validity) };
      let next = 0;
      let left = 0;
      const body = new ReadableStream<Uint8Array>({
        async pull(ctrl) {
          while (next < rows.length) {
            const row = rows[next++] as (typeof rows)[number];
            const ref = {
              accountId,
              folder,
              uid: Number(row.uid),
              messageId: row.message_id,
              ...uidValidity,
            };
            let raw: Uint8Array;
            try {
              raw = await withTimeout(engine.fetchRaw(ref), MAIL_EXPORT_FETCH_TIMEOUT_MS);
            } catch (err) {
              if (gone(err)) {
                left++;
                continue;
              }
              // Cut the download: the browser reports a failed file instead of saving a short one.
              log.warn(
                { err, accountId, done: next - 1, of: rows.length },
                'mail export: a message read failed',
              );
              release();
              ctrl.error(new Error('mail export: a message could not be read'));
              return;
            }
            const flags = Array.isArray(row.flags) ? (row.flags as unknown[]) : [];
            ctrl.enqueue(
              mboxEntry(raw, row.date ? new Date(row.date) : new Date(0), {
                seen: row.is_read === true,
                flagged: row.is_starred === true,
                answered: flags.includes('\\Answered'),
              }),
            );
            return;
          }
          if (left > 0)
            log.info({ accountId, left }, 'mail export: messages gone from the server since the sync');
          release();
          ctrl.close();
        },
        cancel() {
          release();
        },
      });
      return new Response(body, {
        status: 200,
        headers: {
          'content-type': 'application/mbox',
          'content-disposition': contentDisposition(exportFileName(folder, new Date())),
          'cache-control': 'no-store',
          'x-message-count': String(rows.length),
        },
      });
    } catch (err) {
      release();
      throw err;
    }
  });

  api.route(R['mailTransfer.check'], async (c, { body }) => {
    const userId = c.get('userId');
    const refused = limited(c, `mailTransfer.check:${userId}`, MAIL_TRANSFER_CHECKS_PER_MINUTE);
    if (refused) return refused;
    const missing = await target(c, body.accountId, body.folder);
    if (missing) return missing;
    // The read model only, one indexed query: a preview of what the import would skip. The import itself
    // asks the mail server before every APPEND, so a message missing here is never added twice.
    const wanted = new Map<string, string[]>();
    for (const id of body.messageIds) {
      const key = normalizeId(id);
      if (!key) continue;
      wanted.set(key, [...(wanted.get(key) ?? []), id]);
    }
    if (wanted.size === 0) return c.json({ known: [] }, 200);
    const spellings = [...wanted.keys()].flatMap((k) => [k, `<${k}>`]);
    const rows = await db
      .selectFrom('messages')
      .select('message_id')
      .where('account_id', '=', body.accountId)
      .where('folder', '=', body.folder)
      .where('is_deleted', '=', false)
      .where('message_id', 'in', spellings)
      .execute();
    const known = new Set<string>();
    for (const r of rows) for (const id of wanted.get(normalizeId(r.message_id ?? '')) ?? []) known.add(id);
    return c.json({ known: [...known] }, 200);
  });

  api.route(R['mailTransfer.import'], async (c, { body }) => {
    const userId = c.get('userId');
    const refused = limited(c, `mailTransfer.import:${userId}`, MAIL_TRANSFER_IMPORTS_PER_MINUTE);
    if (refused) return refused;
    const running = inFlight.get(userId) ?? 0;
    if (running >= MAIL_TRANSFER_IMPORTS_IN_FLIGHT)
      return c.json({ error: 'An import is already running, wait for it to finish' }, 429);
    const { accountId, folder, messages } = body;
    inFlight.set(userId, running + 1);
    try {
      const missing = await target(c, accountId, folder);
      if (missing) return missing;
      const results = await locks.run(`${accountId}\n${folder}`, async () => {
        const out: Outcome[] = [];
        /** Normalized Message-IDs this batch found or stored. */
        const done = new Set<string>();
        let errorsInARow = 0;
        for (const [index, m] of messages.entries()) {
          if (errorsInARow >= MAIL_TRANSFER_ERRORS_IN_A_ROW) {
            out.push({ index, status: 'failed', error: NOT_TRIED, code: 'not_tried' });
            continue;
          }
          const p = prepareMessage(m.raw);
          if (!p.ok) {
            out.push({ index, status: 'failed', error: p.error, code: p.code });
            continue;
          }
          const key = normalizeId(p.messageId);
          if (done.has(key)) {
            out.push({ index, status: 'skipped' });
            continue;
          }
          let uid: number | null;
          try {
            uid = await engine.findUidByMessageId(accountId, folder, p.messageId);
          } catch (err) {
            errorsInARow++;
            log.warn({ err, accountId }, 'mail import: the folder search failed, message not added');
            out.push({ index, status: 'failed', error: CHECK_FAILED, code: 'check_failed' });
            continue;
          }
          if (uid !== null) {
            errorsInARow = 0;
            done.add(key);
            out.push({ index, status: 'skipped' });
            continue;
          }
          try {
            await engine.append(accountId, folder, p.raw, p.flags, p.internalDate);
          } catch (err) {
            // Maybe stored without an answer: the next try searches first, so it cannot add it twice.
            errorsInARow++;
            log.warn({ err, accountId }, 'mail import: APPEND failed');
            out.push({ index, status: 'failed', error: APPEND_FAILED, code: 'append_failed' });
            continue;
          }
          errorsInARow = 0;
          done.add(key);
          out.push({ index, status: 'imported' });
        }
        return out;
      });
      return c.json({ results }, 200);
    } finally {
      const left = (inFlight.get(userId) ?? 1) - 1;
      if (left > 0) inFlight.set(userId, left);
      else inFlight.delete(userId);
    }
  });
}
