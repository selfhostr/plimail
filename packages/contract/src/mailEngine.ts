// The only boundary between the API (apps/api) and the IMAP engine (packages/imap).
// Draft from docs/PLAN.md, to be frozen by both developers at the end of phase 0.

export type MessageRef = {
  accountId: string;
  folder: string;
  uid: number;
  messageId: string | null;
};

export type Flag = '\\Seen' | '\\Flagged' | '\\Answered' | '\\Draft' | (string & {});

export type StoredBody = { html: string | null; text: string | null; attachments: AttachmentMeta[] };

export type AttachmentMeta = { partId: string; filename: string | null; contentType: string; size: number };

export type MoveResult = { moved: Array<{ from: MessageRef; newUid: number | null }> };

export type AccountHealth = {
  connected: boolean;
  idling: boolean;
  lastSyncAt: string | null;
  lastError: string | null;
};

export type EngineEvent =
  | { type: 'sync_complete'; accountId: string; folder: string }
  | { type: 'flags_synced'; accountId: string; folder: string }
  | { type: 'folders_synced'; accountId: string }
  | { type: 'new_messages'; accountId: string; folder: string; count: number }
  | { type: 'folder_counts'; accountId: string; folder: string; total: number; unread: number }
  | { type: 'account_error'; accountId: string; error: string };

export interface MailEngine {
  start(accountId: string): Promise<void>;
  stop(accountId: string): Promise<void>;
  syncFolder(accountId: string, folder: string): Promise<void>;
  fetchBody(ref: MessageRef): Promise<StoredBody>;
  setFlags(refs: MessageRef[], flags: Flag[], mode: 'add' | 'remove'): Promise<void>;
  /** Refuses to act when the Message-ID found on the server differs from ref.messageId. */
  move(refs: MessageRef[], target: string): Promise<MoveResult>;
  /** Refuses to act when the Message-ID found on the server differs from ref.messageId. */
  remove(refs: MessageRef[]): Promise<void>;
  append(accountId: string, folder: string, raw: Uint8Array, flags: Flag[]): Promise<number>;
  health(accountId: string): AccountHealth;
  on(type: EngineEvent['type'], fn: (event: EngineEvent) => void): () => void;
}
