// SendStore in memory, for the route tests. It keeps the rules the Postgres store applies (ownership,
// Drafts and Sent resolution, live rows only) so the routes can be tested without a database.
import { randomUUID } from 'node:crypto';
import type { SentRowMeta } from '@plimail/smtp';
import {
  type MessageRow,
  type ReplyDraftMatch,
  type ReplyDraftQuery,
  type SendTables,
  SIGNATURE_IMAGE_QUOTA,
  type SignatureImageRow,
} from './store.ts';

export type MemoryFolder = { accountId: string; path: string; specialUse: string | null };

export class MemorySendStore implements SendTables {
  readonly prefs = new Map<string, Record<string, unknown>>();
  readonly folders: MemoryFolder[] = [];
  readonly messages = new Map<string, MessageRow & { date?: Date; body?: string | null }>();
  readonly contacts = new Map<string, { sendCount: number; lastSent: Date }>();
  readonly images = new Map<string, SignatureImageRow & { userId: string }>();
  /** Account owners, for the ownership checks (accounts live in the accounts domain's store). */
  private readonly owners: (accountId: string) => string | undefined;

  constructor(owners: (accountId: string) => string | undefined) {
    this.owners = owners;
  }

  // ── Test helpers ──

  /** The folders sync would have created for a new account. */
  addFolders(accountId: string): void {
    this.folders.push(
      { accountId, path: 'INBOX', specialUse: null },
      { accountId, path: 'Sent', specialUse: '\\Sent' },
      { accountId, path: 'Drafts', specialUse: '\\Drafts' },
      { accountId, path: 'Junk', specialUse: '\\Junk' },
    );
  }

  addMessage(accountId: string, over: Partial<MessageRow> = {}): MessageRow {
    const m: MessageRow = {
      id: randomUUID(),
      account_id: accountId,
      folder: 'INBOX',
      uid: 1,
      uid_validity: 1,
      message_id: `<${randomUUID()}@example.org>`,
      subject: 'Hello',
      from_name: 'Bob',
      from_email: 'bob@example.org',
      to_addresses: [{ name: 'Ana', email: 'ana@example.test' }],
      cc_addresses: [],
      bcc_addresses: [],
      reply_to: [],
      in_reply_to: null,
      thread_references: null,
      thread_id: null,
      thread_key: null,
      flags: [],
      is_bulk: false,
      list_unsubscribe: null,
      reaction_emoji: null,
      has_attachments: false,
      attachments: [],
      is_draft: false,
      ...over,
    };
    this.messages.set(m.id, m);
    return m;
  }

  // ── SendTables ──

  async preferences(userId: string) {
    return this.prefs.get(userId) ?? {};
  }

  async message(userId: string, id: string) {
    const m = this.messages.get(id);
    if (!m) return null;
    return this.owners(m.account_id) === userId ? m : null;
  }

  async addRowFlags(id: string, flags: string[]) {
    const m = this.messages.get(id);
    if (m) m.flags = [...m.flags.filter((f) => !flags.includes(f)), ...flags];
  }

  async folderRole(accountId: string, folder: string) {
    const f = this.folders.find((x) => x.accountId === accountId && x.path === folder);
    return String(f?.specialUse ?? '')
      .replaceAll('\\', '')
      .toLowerCase();
  }

  async sentFolder(accountId: string) {
    return this.folders.find((f) => f.accountId === accountId && f.specialUse === '\\Sent')?.path ?? null;
  }

  async draftsFolder(accountId: string) {
    return this.folders.find((f) => f.accountId === accountId && f.specialUse === '\\Drafts')?.path ?? null;
  }

  async isDraftsFolder(accountId: string, folder: string) {
    return this.folders.some(
      (f) => f.accountId === accountId && f.path === folder && f.specialUse === '\\Drafts',
    );
  }

  private at(accountId: string, folder: string, uid: number) {
    return [...this.messages.values()].find(
      (m) => m.account_id === accountId && m.folder === folder && m.uid === uid,
    );
  }

  async rowMessageId(accountId: string, folder: string, uid: number) {
    const m = this.at(accountId, folder, uid);
    return m === undefined ? undefined : m.message_id;
  }

  /** These rows keep no snippet: an encrypted draft is then known by its headers. */
  async rowSnippet(accountId: string, folder: string, uid: number) {
    return this.at(accountId, folder, uid) === undefined ? undefined : null;
  }

  async writeSentRow(
    accountId: string,
    folder: string,
    uid: number,
    meta: SentRowMeta,
    reaction?: { emoji: string },
  ) {
    const old = this.at(accountId, folder, uid);
    if (old) this.messages.delete(old.id);
    this.addMessage(accountId, {
      folder,
      uid,
      message_id: meta.messageId,
      subject: meta.subject,
      from_name: meta.from.name,
      from_email: meta.from.address,
      to_addresses: meta.to.map((email) => ({ email })),
      cc_addresses: meta.cc.map((email) => ({ email })),
      bcc_addresses: meta.bcc.map((email) => ({ email })),
      in_reply_to: meta.inReplyTo,
      thread_references: meta.references,
      flags: ['\\Seen'],
      reaction_emoji: reaction?.emoji ?? null,
    });
  }

  async writeDraftRow(accountId: string, folder: string, uid: number, draft: { messageId: string }) {
    const old = this.at(accountId, folder, uid);
    if (old) this.messages.delete(old.id);
    this.addMessage(accountId, {
      folder,
      uid,
      message_id: draft.messageId,
      flags: ['\\Draft', '\\Seen'],
      is_draft: true,
    });
  }

  async deleteRow(accountId: string, folder: string, uid: number) {
    const m = this.at(accountId, folder, uid);
    if (m) this.messages.delete(m.id);
  }

  readonly seals: { userId: string; messageId: string; digest: string; recipients: string[] }[] = [];

  async recordSeal(userId: string, seal: { messageId: string; digest: string; recipients: string[] }) {
    this.seals.push({ userId, ...seal });
  }

  async learnRecipients(userId: string, addresses: string[], at: Date) {
    for (const a of addresses) {
      // `Name <addr>` as the user wrote it, or a bare address.
      const address = (/<([^>]+)>\s*$/.exec(a)?.[1] ?? a).trim();
      const k = `${userId}:${address.toLowerCase()}`;
      const c = this.contacts.get(k);
      this.contacts.set(k, { sendCount: (c?.sendCount ?? 0) + 1, lastSent: at });
    }
  }

  async reactionsSent(accountId: string, inReplyTo: string, own: string[], emoji: string) {
    const mine = [...this.messages.values()].filter(
      (m) =>
        m.account_id === accountId &&
        m.in_reply_to === inReplyTo &&
        m.reaction_emoji &&
        own.includes(String(m.from_email).toLowerCase()),
    );
    const emojis = new Set(mine.map((m) => m.reaction_emoji));
    return { count: emojis.size, same: emojis.has(emoji) };
  }

  async replyDrafts(q: ReplyDraftQuery) {
    const out = new Map<string, ReplyDraftMatch>();
    for (const id of q.ids) {
      const row = await this.message(q.userId, id);
      if (row?.folder !== 'INBOX' || (q.accountId && row.account_id !== q.accountId)) continue;
      const chain = new Set(
        q.threaded && row.thread_key
          ? [...this.messages.values()]
              .filter((m) => m.folder === 'INBOX' && m.thread_key === row.thread_key)
              .map((m) => m.message_id)
          : [row.message_id],
      );
      const draft = [...this.messages.values()].find(
        (m) =>
          m.account_id === row.account_id &&
          this.folders.some(
            (f) => f.accountId === m.account_id && f.path === m.folder && f.specialUse === '\\Drafts',
          ) &&
          (chain.has(m.in_reply_to) ||
            String(m.thread_references ?? '')
              .split(/\s+/)
              .some((r) => chain.has(r))),
      );
      out.set(id, draft ? { exists: true, accountId: draft.account_id, draft } : { exists: false });
    }
    return out;
  }

  async signatureImages(userId: string, ids: string[]) {
    return ids
      .map((id) => this.images.get(id))
      .filter((i): i is SignatureImageRow & { userId: string } => i?.userId === userId);
  }

  async addSignatureImage(userId: string, img: Omit<SignatureImageRow, 'id'>) {
    const mine = [...this.images.values()].filter((i) => i.userId === userId);
    const bytes = mine.reduce((n, i) => n + i.data.length, 0);
    if (
      mine.length + 1 > SIGNATURE_IMAGE_QUOTA.count ||
      bytes + img.data.length > SIGNATURE_IMAGE_QUOTA.bytes
    ) {
      return 'quota' as const;
    }
    const id = randomUUID();
    this.images.set(id, { ...img, id, userId });
    return { id };
  }
}
