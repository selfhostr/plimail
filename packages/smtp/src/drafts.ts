import {
  type BuiltMessage,
  buildMessage,
  type HtmlTools,
  type Identity,
  type OutgoingAttachment,
  renderRaw,
} from './compose.ts';
import { SendError } from './errors.ts';
import {
  checkComposeFont,
  checkedPgp,
  forwardedParts,
  headerSafe,
  PGP_REFUSED,
  type PgpPayload,
  type SendInput,
} from './input.ts';
import type { Log, OutgoingMailbox } from './ports.ts';
import { silentLog } from './ports.ts';

// Drafts (specs/api/mail-send.md, mailSend.saveDraft and mailSend.deleteDraft): the new copy is
// APPENDed first, the old one expunged only after, and only when the server copy at its uid still has
// the Message-ID of its local row (INV-01). An autosave can never take the only copy with it.

const MAX_DRAFT_FILES = 5;
const MAX_DRAFT_BYTES = 15 * 1024 * 1024;
const MAX_REFERENCES = 8192;
const ONE_ID_RE = /^<[^<>\s]+>$/;
const IDS_RE = /^\s*<[^<>\s]+>(\s+<[^<>\s]+>)*\s*$/;

/** Database work of drafts, done by apps/api (it owns `folders`, `messages` and the events). */
export interface DraftBookkeeping {
  /** The account's Drafts folder (mapping, else `\Drafts`), or null. */
  draftsFolder(accountId: string): Promise<string | null>;
  /** Whether `folder` is a Drafts folder of the account (mapping, any Drafts path, `\Drafts`). */
  isDraftsFolder(accountId: string, folder: string): Promise<boolean>;
  /** Whether the user owns the account. */
  ownsAccount(userId: string, accountId: string): Promise<boolean>;
  /** The Message-ID of the local row at that uid: undefined without a row, null for a row without one. */
  rowMessageId(accountId: string, folder: string, uid: number): Promise<string | null | undefined>;
  /**
   * Whether the copy at that uid is encrypted. A client that cannot read one shows it empty: what it then saves,
   * sends or throws away must not take the draft with it.
   */
  isEncrypted(accountId: string, folder: string, uid: number, messageId: string): Promise<boolean>;
  writeDraftRow(
    accountId: string,
    folder: string,
    uid: number,
    draft: { messageId: string; raw: Buffer; keepBody: boolean },
  ): Promise<void>;
  deleteRow(accountId: string, folder: string, uid: number): Promise<void>;
  /** `drafts_changed` and a count refresh of the folder. */
  changed(userId: string, accountId: string, folder: string): void;
}

/** Drafts additionally need an expunge without a row to check against (a uid the composer saved itself). */
export interface DraftMailbox extends OutgoingMailbox {
  removeUnchecked(accountId: string, folder: string, uid: number): Promise<void>;
}

export type DraftDeps = {
  mailbox: DraftMailbox;
  drafts: DraftBookkeeping;
  html: HtmlTools;
  log?: Log;
  mailer?: string;
  /** The message with an encrypted body in place of its own (RFC 3156). Without it such a draft is refused. */
  renderPgp?: (mail: BuiltMessage['mail'], pgp: PgpPayload) => Promise<Buffer>;
};

/** A draft that only a client holding the user's key can go on with. */
const DRAFT_ENCRYPTED = () =>
  new SendError(
    409,
    'This draft is encrypted. Open it in Plimail on the web, with your key, to go on with it.',
    'draft_encrypted',
  );

export type DraftInput = SendInput & {
  /** The client has read the encrypted draft it replaces. */
  existingEncrypted: boolean;
  existing: { uid: unknown; folder: unknown; accountId: unknown };
  includeIdentity: boolean;
};

/** A positive integer uid, never a range or a list (`1:*` would expunge the folder). */
export function singleUid(value: unknown): number | null {
  const n =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && /^\d{1,10}$/.test(value)
        ? Number(value)
        : Number.NaN;
  return Number.isSafeInteger(n) && n > 0 && n <= 0xffffffff ? n : null;
}

function addressList(value: unknown): string[] {
  const list = Array.isArray(value) ? value : typeof value === 'string' ? [value] : [];
  return list.filter((v): v is string => typeof v === 'string' && v.trim() !== '').map((v) => headerSafe(v));
}

/** The draft body of the composer, checked. Recipients may be empty or partial: it is a draft. */
export function validateDraftInput(
  raw: unknown,
  /** The route widens the limits when the draft also names uploads: 100 files and 25 MB in all. */
  limits: { files: number; bytes: number } | null = null,
): DraftInput {
  const b = (raw ?? {}) as Record<string, unknown>;
  if (typeof b.accountId !== 'string' || !b.accountId) throw new SendError(400, 'accountId required');
  let pgp: PgpPayload | undefined;
  if (b.pgp !== undefined && b.pgp !== null) {
    pgp = checkedPgp(b.pgp);
    if (pgp.kind !== 'encrypted') throw new SendError(400, PGP_REFUSED);
    // What is beside the ciphertext would be stored in the clear.
    const beside =
      ['body', 'quotedBody', 'quotedBodyHtml', 'editedSignature'].some((k) => b[k]) ||
      ['attachments', 'forwardedAttachments', 'uploadedAttachments', 'bcc'].some(
        (k) => Array.isArray(b[k]) && (b[k] as unknown[]).length > 0,
      );
    if (beside) throw new SendError(400, 'An encrypted draft carries its content inside the encryption');
  }
  const inReplyTo = headerSafe(b.inReplyTo);
  const references = headerSafe(b.references);
  if (
    (inReplyTo && !ONE_ID_RE.test(inReplyTo)) ||
    (references && (references.length > MAX_REFERENCES || !IDS_RE.test(references)))
  ) {
    throw new SendError(400, 'Invalid reply header');
  }
  const files = b.attachments === undefined ? [] : b.attachments;
  if (!Array.isArray(files)) throw new SendError(400, 'Invalid attachment');
  const maxFiles = limits?.files ?? MAX_DRAFT_FILES;
  const maxBytes = limits?.bytes ?? MAX_DRAFT_BYTES;
  if (files.length > maxFiles) throw new SendError(400, `attachments: ${maxFiles} files max`);
  let total = 0;
  const attachments = files.map((f: Record<string, unknown>) => {
    if (!f || typeof f !== 'object') throw new SendError(400, 'Invalid attachment');
    const name = f.filename;
    // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what it refuses
    if (typeof name !== 'string' || !name || name.length > 200 || /[/\\\x00-\x1f\x7f]/.test(name)) {
      throw new SendError(400, 'Invalid attachment filename');
    }
    if (typeof f.contentBase64 !== 'string' || !/^[A-Za-z0-9+/=\s]*$/.test(f.contentBase64)) {
      throw new SendError(400, 'Invalid attachment content');
    }
    total += Buffer.byteLength(f.contentBase64, 'base64');
    if (total > maxBytes) {
      throw new SendError(400, `Attachments are too large (${maxBytes / 1024 / 1024} MB max)`);
    }
    return {
      filename: name,
      content: f.contentBase64,
      ...(typeof f.contentType === 'string' ? { contentType: f.contentType } : {}),
    };
  });
  const sig = b.editedSignature;
  return {
    accountId: b.accountId,
    aliasId: typeof b.aliasId === 'string' && b.aliasId ? b.aliasId : undefined,
    to: addressList(b.to),
    cc: addressList(b.cc),
    bcc: addressList(b.bcc),
    subject: headerSafe(b.subject),
    body: typeof b.body === 'string' ? b.body : '',
    bodyIsHtml: b.bodyIsHtml === true,
    quotedBody: typeof b.quotedBody === 'string' ? b.quotedBody : undefined,
    quotedBodyHtml: typeof b.quotedBodyHtml === 'string' ? b.quotedBodyHtml : undefined,
    inReplyTo: inReplyTo || undefined,
    references: references || undefined,
    editedSignature: sig === undefined ? undefined : typeof sig === 'string' && sig ? sig : null,
    // Kept in the saved copy (X-Priority, Disposition-Notification-To), so reopening the draft restores them.
    priority: b.priority === 'high' || b.priority === 'low' ? b.priority : 'normal',
    readReceipt: b.readReceipt === true,
    composeFont: checkComposeFont(b.composeFont),
    attachments,
    forwardedAttachments: forwardedParts(b.forwardedAttachments),
    forwardedMessages: [],
    existing: { uid: b.existingUid, folder: b.existingFolder, accountId: b.existingAccountId ?? b.accountId },
    existingEncrypted: b.existingEncrypted === true,
    includeIdentity: b.includeIdentity === true,
    ...(pgp ? { pgp } : {}),
  };
}

type OldCopy = { accountId: string; folder: string; uid: number; messageId: string };

/** The previous copy, pinned down before anything is appended, or null (it is then left in place). */
async function pinOldCopy(userId: string, input: DraftInput, deps: DraftDeps): Promise<OldCopy | null> {
  const { uid: rawUid, folder, accountId } = input.existing;
  if (rawUid === undefined || rawUid === null) return null;
  const log = deps.log ?? silentLog;
  const uid = singleUid(rawUid);
  if (uid === null || typeof folder !== 'string' || typeof accountId !== 'string') {
    log.error(
      { uid: String(rawUid) },
      'draft replace: previous copy not a single uid in a folder; left in place',
    );
    return null;
  }
  if (
    !(await deps.drafts.ownsAccount(userId, accountId)) ||
    !(await deps.drafts.isDraftsFolder(accountId, folder))
  ) {
    log.error(
      { accountId, folder },
      'draft replace: previous copy not in a Drafts folder of the user; left in place',
    );
    return null;
  }
  const messageId = await deps.drafts.rowMessageId(accountId, folder, uid);
  if (!messageId) {
    log.error(
      { accountId, folder, uid },
      'draft replace: previous copy has no local row with a Message-ID; left in place',
    );
    return null;
  }
  return { accountId, folder, uid, messageId };
}

export type SaveDraftResult = { uid: number | null; folder: string; messageId?: string };

/** Saves the composer's draft. `identity` is resolved by the caller (signature: edited or stored). */
export async function saveDraft(
  userId: string,
  input: DraftInput,
  identity: Identity,
  deps: DraftDeps,
  /** Parts of other messages the caller fetched for `input.forwardedAttachments`. */
  extra: OutgoingAttachment[] = [],
): Promise<SaveDraftResult> {
  const log = deps.log ?? silentLog;
  const folder = await deps.drafts.draftsFolder(input.accountId);
  if (!folder) throw new SendError(422, 'No Drafts folder found for this account');
  const old = await pinOldCopy(userId, input, deps);
  if (
    old &&
    !input.existingEncrypted &&
    (await deps.drafts.isEncrypted(old.accountId, old.folder, old.uid, old.messageId))
  )
    throw DRAFT_ENCRYPTED();

  const built = buildMessage(input, identity, deps.html, extra, {
    draft: true,
    ...(deps.mailer ? { mailer: deps.mailer } : {}),
  });
  if (input.pgp && !deps.renderPgp) throw new SendError(400, PGP_REFUSED);
  const raw =
    input.pgp && deps.renderPgp ? await deps.renderPgp(built.mail, input.pgp) : await renderRaw(built.mail);
  let uid: number | null;
  try {
    uid = await deps.mailbox.append(input.accountId, folder, raw, ['\\Draft', '\\Seen']);
    // Without UIDPLUS the server does not say: find it by its new Message-ID.
    uid ??= await deps.mailbox.findUidByMessageId(input.accountId, folder, built.messageId);
  } catch (err) {
    throw new SendError(500, err instanceof Error ? err.message : 'Could not save the draft');
  }
  if (uid !== null) {
    await deps.drafts
      .writeDraftRow(input.accountId, folder, uid, {
        messageId: built.messageId,
        raw,
        keepBody: input.attachments.length + extra.length === 0 && !input.pgp,
      })
      .catch((err) => log.warn({ err }, 'draft row not written'));
  }

  // Only now the old copy goes, and only if it is still the message its row describes.
  if (old && !(old.accountId === input.accountId && old.folder === folder && old.uid === uid)) {
    try {
      const outcome = await deps.mailbox.removeIfMessageId(old);
      if (outcome === 'mismatch')
        log.error({ ...old }, 'draft replace: the old uid now holds another message; kept');
      else await deps.drafts.deleteRow(old.accountId, old.folder, old.uid);
      if (old.accountId !== input.accountId) deps.drafts.changed(userId, old.accountId, old.folder);
    } catch (err) {
      log.error({ err }, 'draft replace: previous copy not removed');
    }
  }
  deps.drafts.changed(userId, input.accountId, folder);
  return { uid, folder, ...(input.includeIdentity ? { messageId: built.messageId } : {}) };
}

/** `DELETE /api/mail/draft/:uid`. Throws SendError with the route's status and message. */
export async function deleteDraft(
  userId: string,
  q: { uid: unknown; accountId: unknown; folder: unknown; encrypted?: boolean },
  deps: DraftDeps,
): Promise<{ ok: true }> {
  const uid = singleUid(q.uid);
  if (uid === null) throw new SendError(400, 'Invalid uid');
  if (typeof q.accountId !== 'string' || !q.accountId || typeof q.folder !== 'string' || !q.folder) {
    throw new SendError(400, 'accountId and folder required');
  }
  const { accountId, folder } = q;
  if (!(await deps.drafts.ownsAccount(userId, accountId))) throw new SendError(404, 'Account not found');
  if (!(await deps.drafts.isDraftsFolder(accountId, folder)))
    throw new SendError(400, 'Folder is not a Drafts folder');
  const messageId = await deps.drafts.rowMessageId(accountId, folder, uid);
  if (messageId && !q.encrypted && (await deps.drafts.isEncrypted(accountId, folder, uid, messageId)))
    throw DRAFT_ENCRYPTED();
  try {
    if (messageId === undefined) {
      await deps.mailbox.removeUnchecked(accountId, folder, uid);
    } else if ((await deps.mailbox.removeIfMessageId({ accountId, folder, uid, messageId })) === 'mismatch') {
      await deps.drafts.deleteRow(accountId, folder, uid);
      await deps.mailbox.syncFolder(accountId, folder).catch(() => {});
      deps.drafts.changed(userId, accountId, folder);
      throw new SendError(
        409,
        'This draft changed on the server and was not deleted. Refresh and try again.',
      );
    } else {
      await deps.drafts.deleteRow(accountId, folder, uid);
    }
  } catch (err) {
    if (err instanceof SendError) throw err;
    throw new SendError(500, err instanceof Error ? err.message : 'Could not delete the draft');
  }
  deps.drafts.changed(userId, accountId, folder);
  return { ok: true };
}
