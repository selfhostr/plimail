import { PassThrough, type Readable } from 'node:stream';
import type { Database, Logger } from '@plimail/core';
import {
  type BodyGuard,
  getStoredBody,
  isStoredBody,
  keepBodySettled,
  needsCidRefetch,
  needsImageRefetch,
  PGP_ENCRYPTED_SNIPPET,
  type StoredAttachment,
  type StoredBody,
  sanitizeEmail,
  storeBody,
  withInlineImages,
  withoutCidMarker,
} from '@plimail/mime';
import type { ImapFlow } from 'imapflow';
import type { WithClient } from '../status/index.ts';
import { downloadBody, EMPTY_BODY, type ServerBody } from './download.ts';
import { createParseWarningReporter, type ParseWarningReporter } from './parseWarnings.ts';
import { type BodyPgp, pgpOfStored } from './pgp.ts';
import { snippetFromBody } from './snippet.ts';

/** The route's deadline for one body fetch. */
export const BODY_FETCH_TIMEOUT_MS = 40_000;

export interface BodyRef {
  /** Row id in `messages`. */
  id: string;
  accountId: string;
  folder: string;
  uid: number | string;
  /**
   * The UIDVALIDITY the row was read under. When given, a download checks it against the server's value at
   * SELECT and refuses a mismatch: the UID would name another message.
   */
  uidValidity?: number;
}

/** The folder was renumbered since the row was read: its UID may name another message. */
export class BodyUidValidityError extends Error {
  readonly expected: number;
  readonly actual: number;
  constructor(folder: string, expected: number, actual: number) {
    super(`UIDVALIDITY of ${folder} is ${actual}, the row was read under ${expected}`);
    this.name = 'BodyUidValidityError';
    this.expected = expected;
    this.actual = actual;
  }
}

export interface BodyServiceDeps {
  db: Database;
  /** Pooled client for the account. */
  withClient: WithClient;
  /** A client from a brand-new login, for the one retry. Defaults to `withClient`. */
  withFreshClient?: WithClient;
  /**
   * The low-priority path for background fetches (prefetch, warm, hover): a pooled lease that leaves the last
   * idle session to the user, and a fresh login under the host's background slot. Default to the above.
   */
  withBackgroundClient?: WithClient;
  withBackgroundFreshClient?: WithClient;
  log: Pick<Logger, 'warn'>;
  /** Tests hand in their own; the default logs through `log` with its own once-per-mail and per-minute limits. */
  parseWarnings?: ParseWarningReporter;
}

// `NoConnection` is imapflow's code for a command whose connection closed under it. Dovecot closes a session
// whose selected folder was deleted and created again by another client once it reads from it (FETCH failed:
// transaction log gone): the fresh login SELECTs again and sees the folder's new UIDVALIDITY (INV-06).
const TRANSIENT =
  /^(command failed|command canceled)$|ECONNRESET|socket hang up|ETIMEDOUT|timed out|EPIPE|^NoConnection$/i;

/** The failures worth one more try over a fresh login. */
export function isTransientImapError(err: unknown): boolean {
  const e = err as { message?: string; code?: string } | null;
  return TRANSIENT.test(e?.message ?? '') || TRANSIENT.test(e?.code ?? '');
}

const isCommandFailed = (err: unknown): boolean => /^command failed$/i.test((err as Error)?.message ?? '');

export interface AttachmentStream {
  stream: Readable;
  contentType: string;
  filename: string;
  /** Bytes, 0 when the server did not say. */
  size: number;
}

/** A served body: what is stored, and the OpenPGP kind the browser decrypts or verifies from the raw message. */
export type ServedBody = StoredBody & { pgp: BodyPgp };

export function createBodyService(deps: BodyServiceDeps) {
  const { db, withClient, log } = deps;
  const parseWarnings = deps.parseWarnings ?? createParseWarningReporter({ log });
  const withFresh = deps.withFreshClient ?? withClient;
  const paths = {
    user: { pooled: withClient, fresh: withFresh },
    background: {
      pooled: deps.withBackgroundClient ?? withClient,
      fresh: deps.withBackgroundFreshClient ?? withFresh,
    },
  };
  let lastUserActivity = 0;

  /**
   * The epoch the row's UID belongs to: the ref's, else the folder row's. Read before the SELECT, so a
   * renumbering the sync recorded since then has already deleted the row (the reset is one transaction).
   * Prefetch and warm hand in rows without one.
   */
  async function expectedUidValidity(ref: BodyRef): Promise<number | undefined> {
    if (ref.uidValidity !== undefined) return ref.uidValidity;
    const folder = await db
      .selectFrom('folders')
      .select('uid_validity')
      .where('account_id', '=', ref.accountId)
      .where('path', '=', ref.folder)
      .executeTakeFirst();
    const known = folder?.uid_validity == null ? undefined : Number(folder.uid_validity);
    return Number.isSafeInteger(known) ? known : undefined;
  }

  function checkEpoch(client: ImapFlow, ref: BodyRef, expected: number | undefined): void {
    const actual = client.mailbox ? client.mailbox.uidValidity : undefined;
    if (expected !== undefined && actual != null && Number(actual) !== expected)
      throw new BodyUidValidityError(ref.folder, expected, Number(actual));
  }

  const download = async (ref: BodyRef, using: WithClient): Promise<ServerBody | null> => {
    const expected = await expectedUidValidity(ref);
    return using(ref.accountId, async (client) => {
      const lock = await client.getMailboxLock(ref.folder);
      try {
        checkEpoch(client, ref, expected);
        return await downloadBody(client, ref.uid);
      } finally {
        lock.release();
      }
    });
  };

  /**
   * One attempt, then at most one more over a fresh login when the failure looks like a dropped connection.
   * `using`: that connection only (a poll-only account's poll, rule 20): no retry, which would be a login.
   */
  async function downloadWithRetry(
    ref: BodyRef,
    background: boolean,
    using?: WithClient,
  ): Promise<ServerBody | null> {
    if (using) return download(ref, using);
    const path = background ? paths.background : paths.user;
    try {
      return await download(ref, path.pooled);
    } catch (err) {
      if (!isTransientImapError(err)) throw err;
      log.warn(
        { accountId: ref.accountId, uid: ref.uid, err },
        'body fetch failed, retrying on a fresh login',
      );
      try {
        return await download(ref, path.fresh);
      } catch (retryErr) {
        // The message may simply be gone: nothing to show, and nothing to store over a good body.
        if (isCommandFailed(retryErr)) return EMPTY_BODY;
        throw retryErr;
      }
    }
  }

  /** The stored body as callers get it. `html` has its images back in it. */
  function present(stored: StoredBody, html: string | null): ServedBody {
    // An empty text only marks a body of attachments as fetched (storeBody): there is no text to show.
    return {
      ...stored,
      html: withoutCidMarker(html),
      text: stored.text || null,
      pgp: pgpOfStored(stored),
    };
  }

  /**
   * The stored body when the server gave nothing better. Images it lost make it an error: a caller that stored
   * what it is given would write the hole over the reference, and no later fetch would fill it.
   */
  async function keep(stored: StoredBody): Promise<ServedBody> {
    const { html, missing } = await withInlineImages(db, stored.html);
    if (missing.length > 0) throw new Error('The images of this message could not be read again');
    return present(stored, html);
  }

  /** Body fetches under way, by row id: a second caller for the same row waits for the first. */
  const inflight = new Map<string, Promise<ServedBody>>();

  /**
   * The body of one message: the stored one when it is there and settled, else downloaded, sanitized once,
   * stored and returned. `background` fetches (prefetch, hover) do not count as user activity and take the
   * low-priority connection path. Concurrent calls for one row share a single fetch and its outcome, error
   * included: two downloads would race to store, and the loser's guard would refuse its write. `using` runs
   * the download on that connection only (the body indexer on a poll's own connection).
   */
  function fetchBody(
    ref: BodyRef,
    opts: { background?: boolean; using?: WithClient } = {},
  ): Promise<ServedBody> {
    if (!opts.background) lastUserActivity = Date.now();
    const running = inflight.get(ref.id);
    if (running) return running;
    const run = loadBody(ref, opts.background === true, opts.using).finally(() => inflight.delete(ref.id));
    inflight.set(ref.id, run);
    return run;
  }

  async function loadBody(ref: BodyRef, background: boolean, using?: WithClient): Promise<ServedBody> {
    const stored = await getStoredBody(db, ref.id);
    if (
      stored &&
      isStoredBody(stored) &&
      !needsCidRefetch(stored.html) &&
      !needsImageRefetch(stored.html, stored.attachments)
    ) {
      const { html, missing } = await withInlineImages(db, stored.html);
      if (missing.length === 0) return present(stored, html);
      log.warn({ id: ref.id, missing: missing.length }, 'stored body without its images, fetching it again');
    }

    const fetched = await downloadWithRetry(ref, background, using);
    const guard: BodyGuard | undefined = stored
      ? { html: stored.html, text: stored.text, uid: ref.uid, folder: ref.folder }
      : undefined;

    if (!fetched || (!fetched.html && !fetched.text && fetched.attachments.length === 0)) {
      // Gone, or an empty answer: a good cached body stays, and a stale HTML one stops being refetched.
      if (stored?.html && guard) {
        const kept = await keepBodySettled(db, ref.id, guard);
        if (kept !== null) return keep({ ...stored, html: kept });
      }
      return stored ? keep(stored) : { html: null, text: null, attachments: [], snippet: null, pgp: null };
    }

    const warnings = [...fetched.warnings];
    const html = fetched.html ? sanitizeEmail(fetched.html, { onWarning: (m) => warnings.push(m) }) : null;
    parseWarnings.report({ ...ref, messageId: fetched.messageId }, warnings);
    // An encrypted message lists as the marker, not as ciphertext; the marker is also how the row remembers it.
    const snippet =
      fetched.pgp === 'encrypted' ? PGP_ENCRYPTED_SNIPPET : snippetFromBody(fetched.text, fetched.html);
    const attachments: StoredAttachment[] = fetched.attachments.map((a) => ({ ...a }));
    const written = await storeBody(
      db,
      ref.id,
      { html, text: fetched.text, attachments, snippet, cidsComplete: fetched.cidsComplete },
      guard ? { over: guard } : {},
    );
    if (!written) log.warn({ id: ref.id }, 'body not stored: the row changed during the fetch');
    return {
      html,
      text: fetched.text,
      attachments,
      snippet: snippet || stored?.snippet || null,
      pgp: fetched.pgp,
    };
  }

  /**
   * One attachment as a stream, by its IMAP part id, decoded. The connection is held until the stream ends
   * or is destroyed. `meta` comes from the stored attachment list when given.
   */
  async function streamAttachment(
    ref: BodyRef,
    part: string,
    known?: StoredAttachment,
  ): Promise<AttachmentStream> {
    const out = new PassThrough();
    const expected = await expectedUidValidity(ref);
    return new Promise<AttachmentStream>((resolve, reject) => {
      let started = false;
      withClient(ref.accountId, async (client) => {
        const lock = await client.getMailboxLock(ref.folder);
        try {
          checkEpoch(client, ref, expected);
          const { meta, content } = await client.download(String(ref.uid), part, { uid: true });
          if (!content) throw new Error('Attachment not found');
          started = true;
          resolve({
            stream: out,
            contentType: known?.type || meta?.contentType || 'application/octet-stream',
            filename: known?.filename || meta?.filename || '',
            size: (typeof known?.size === 'number' ? known.size : 0) || meta?.expectedSize || 0,
          });
          await new Promise<void>((done) => {
            content.on('error', (e) => {
              out.destroy(e);
              done();
            });
            out.on('close', () => {
              content.destroy();
              done();
            });
            content.on('end', done);
            content.pipe(out);
          });
        } finally {
          lock.release();
        }
      }).catch((err) => {
        if (started) out.destroy(err as Error);
        else reject(err as Error);
      });
    });
  }

  return {
    fetchBody,
    streamAttachment,
    /** The user did something: background prefetching waits until they are quiet again. */
    noteUserActivity: () => {
      lastUserActivity = Date.now();
    },
    lastUserActivity: () => lastUserActivity,
    /** Warnings of parsed mail since start, per kind, for one account (shown in the engine's health). */
    parseWarningCounts: (accountId: string) => parseWarnings.counts(accountId),
    parseWarningsSuppressed: () => parseWarnings.suppressedTotal(),
  };
}

export type BodyService = ReturnType<typeof createBodyService>;
