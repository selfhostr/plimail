// What this package needs from the outside, injected by apps/api. Nothing here depends on packages/imap:
// the mailbox calls are declared locally and listed in the PR for the MailEngine freeze (issue #3).

import type { BuiltMessage } from './compose.ts';

/** A message on the server, as the UID and Message-ID checks of the engineering rules need it. */
/** `messageId` null: the engine checks date, sender and subject of the row instead (INV-01). */
export type MailboxRef = { accountId: string; folder: string; uid: number; messageId: string | null };

/** What a guarded expunge found: done, refused because the uid holds another message, or nothing there. */
export type GuardedRemoval = 'removed' | 'mismatch' | 'gone';

/** IMAP calls of the sending side. Each must time out on its own (INV-18) and never retry an APPEND. */
export interface OutgoingMailbox {
  /** APPEND once. The new uid, or null when the server does not say (no UIDPLUS). */
  append(accountId: string, folder: string, raw: Uint8Array, flags: string[]): Promise<number | null>;
  /** `UID SEARCH HEADER Message-ID` in one folder: the uid, or null. */
  findUidByMessageId(accountId: string, folder: string, messageId: string): Promise<number | null>;
  /** Expunges `ref.uid` only when the copy there is the row's message (INV-01). */
  removeIfMessageId(ref: MailboxRef): Promise<GuardedRemoval>;
  /** Pulls one folder (MailEngine.syncFolder). */
  syncFolder(accountId: string, folder: string): Promise<void>;
}

/** The Sent row written right after our own APPEND, so the folder shows it before the next sync. */
export type SentRowMeta = {
  messageId: string;
  subject: string;
  from: { name: string; address: string };
  to: string[];
  cc: string[];
  bcc: string[];
  /** 200 characters of the text body, whitespace collapsed. */
  snippet: string;
  date: Date;
  inReplyTo: string | null;
  references: string | null;
  /** Inline images do not count. */
  hasAttachments: boolean;
};

/** A saved draft named by the composer: the copy to replace or to delete once sent. */
export type DraftPointer = {
  uid: unknown;
  folder: unknown;
  accountId: unknown;
  /** True: the client has read this encrypted draft. An encrypted one is not deleted without it. */
  encrypted?: unknown;
};

/** Database work around a send, done by apps/api (it owns the messages, folders and contacts tables). */
export interface SendBookkeeping {
  /** The account's Sent folder (mapping, else `\Sent`), or null. */
  sentFolder(accountId: string): Promise<string | null>;
  /** Writes the local Sent row for a copy found or appended at `uid`. */
  writeSentRow(accountId: string, folder: string, uid: number, meta: SentRowMeta): Promise<void>;
  /**
   * Deletes the draft the message was written in, with the draft-replace checks of the spec. Never
   * throws for a refusal; emits `drafts_changed` when it deleted something.
   */
  deleteSentDraft(userId: string, draft: DraftPointer): Promise<void>;
  /** Deletes the uploads (`mailSend.uploadAttachment`) of a message that has left. */
  freeUploads?(userId: string, ids: readonly string[]): Promise<void>;
  /** Upserts each address into the user's `Personal` address book (send_count, last_sent). */
  learnRecipients(userId: string, addresses: string[], at: Date): Promise<void>;
  /**
   * Marks the original a delivered message answered or forwarded (`\Answered`, `$ReplyAll`, `$Forwarded`).
   * Optional: a store that does not know it leaves the original alone. Failures are logged, never raised.
   */
  markHandled?(
    userId: string,
    handled: { messageId: string; kind: 'reply' | 'replyAll' | 'forward' },
  ): Promise<void>;
  /**
   * Written BEFORE the message goes out, so that a copy that reaches another account of this instance within seconds
   * finds it: the fingerprint of the headers and the hashed envelope recipients. Failures are logged and never stop
   * the send.
   */
  recordSeal?(userId: string, built: BuiltMessage): Promise<void>;
}

/** Runs `fn` after `ms` without keeping the process alive; errors are the caller's to catch. */
export type Later = (ms: number, fn: () => Promise<void> | void) => void;

export const defaultLater: Later = (ms, fn) => {
  const timer = setTimeout(() => {
    void Promise.resolve()
      .then(fn)
      .catch(() => {});
  }, ms);
  timer.unref?.();
};

/** Minimal logger shape (pino's). */
export type Log = {
  info(obj: object, msg: string): void;
  warn(obj: object, msg: string): void;
  error(obj: object, msg: string): void;
};

export const silentLog: Log = { info() {}, warn() {}, error() {} };
