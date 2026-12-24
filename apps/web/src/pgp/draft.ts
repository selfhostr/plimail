// The draft of a message to be encrypted, encrypted to the user's own key (specs/api/mail-send.md, "Encrypted
// drafts"). Inside, a MIME entity: the text, for any OpenPGP mail program, and `plimail-draft.json`, what the
// composer goes on from. What is read back is checked field by field: whoever can write in the mailbox can put a
// message there, encrypted to a key that is public.
import { uuid } from '../app/uuid.ts';
import type {
  Attachment,
  ComposeDraft,
  DraftPointer,
  Recipient,
  SaveDraftBody,
} from '../screens/compose/draft.ts';
import { draftBody, emptyDraft } from '../screens/compose/draft.ts';
import type { Body, Message } from '../screens/compose/reply.ts';
import { savedDraftOf } from '../screens/compose/savedDraft.ts';
import type { Opened } from './mime.ts';
import { buildMimeEntity, entityBytes } from './mimeBuild.ts';
import { encryptMime } from './openpgp.ts';

const FILE = 'plimail-draft.json';
/** Encoded three times over, more would pass what the server takes (35 MB): the draft is then kept without them. */
export const SEALED_MAX_FILES_BYTES = 10 * 1024 * 1024;

export const sealedKeepsFiles = (d: ComposeDraft): boolean =>
  d.attachments.reduce((n, a) => n + a.size, 0) <= SEALED_MAX_FILES_BYTES;

/** The body of `mailSend.saveDraft`: the ciphertext, and beside it what a sent message shows too. */
export async function sealedDraftBody(d: ComposeDraft, ownPublic: string): Promise<SaveDraftBody> {
  const { pointer: _pointer, images: _images, ...state } = d;
  const kept = sealedKeepsFiles(d) ? state : { ...state, attachments: [] };
  const entity = buildMimeEntity({
    text: d.text + (d.reply?.quotedBody ?? ''),
    attachments: [
      {
        filename: FILE,
        mimeType: 'application/json',
        data: new TextEncoder().encode(JSON.stringify({ v: 1, draft: kept })),
      },
    ],
  });
  const encrypted = await encryptMime(entityBytes(entity), { recipientArmored: [ownPublic] });
  const all = draftBody({ ...d, attachments: [] });
  return {
    accountId: all.accountId,
    ...(all.aliasId ? { aliasId: all.aliasId } : {}),
    ...(all.to ? { to: all.to } : {}),
    ...(all.cc ? { cc: all.cc } : {}),
    subject: d.subject,
    ...(all.inReplyTo ? { inReplyTo: all.inReplyTo } : {}),
    ...(all.references ? { references: all.references } : {}),
    ...(all.existingUid !== undefined
      ? {
          existingUid: all.existingUid,
          existingFolder: all.existingFolder,
          existingAccountId: all.existingAccountId,
        }
      : {}),
    ...(all.existingEncrypted ? { existingEncrypted: true } : {}),
    pgp: { encrypted },
  };
}

type Json = Record<string, unknown>;
const record = (v: unknown): Json | null =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Json) : null;
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
const records = (v: unknown): Json[] =>
  (Array.isArray(v) ? v : []).map(record).filter((x): x is Json => x !== null);

const recipients = (v: unknown): Recipient[] =>
  records(v).flatMap((r) => {
    const email = str(r.email);
    return email ? [{ email, name: str(r.name) ?? null }] : [];
  });

const files = (v: unknown): Attachment[] =>
  records(v).flatMap((a) => {
    const content = str(a.content);
    if (content === undefined || !/^[A-Za-z0-9+/]*={0,2}$/.test(content)) return [];
    return [
      {
        id: uuid(),
        filename: (str(a.filename) ?? 'attachment').replace(/[/\\\p{Cc}]/gu, '_').slice(0, 200),
        contentType: str(a.contentType) ?? 'application/octet-stream',
        size: Math.floor((content.replace(/=+$/, '').length * 3) / 4),
        content,
      },
    ];
  });

function replyOf(v: unknown): ComposeDraft['reply'] {
  const r = record(v);
  if (!r) return null;
  const out: NonNullable<ComposeDraft['reply']> = {};
  for (const k of ['inReplyTo', 'references', 'quotedBody', 'quotedBodyHtml'] as const) {
    const value = str(r[k]);
    if (value !== undefined) out[k] = value;
  }
  const forwarded = records(r.forwardedAttachments).flatMap((f) => {
    const messageId = str(f.messageId);
    const part = str(f.part);
    if (!messageId || !part) return [];
    const filename = str(f.filename);
    const contentId = str(f.contentId);
    return [
      {
        messageId,
        part,
        ...(filename !== undefined ? { filename } : {}),
        ...(typeof f.size === 'number' ? { size: f.size } : {}),
        ...(contentId ? { contentId } : {}),
      },
    ];
  });
  if (forwarded.length) out.forwardedAttachments = forwarded;
  const handled = record(r.handled);
  const messageId = str(handled?.messageId);
  const kind = handled?.kind;
  if (messageId && (kind === 'reply' || kind === 'replyAll' || kind === 'forward'))
    out.handled = { messageId, kind };
  return out;
}

function stateOf(bytes: Uint8Array): Json | null {
  try {
    return record(record(JSON.parse(new TextDecoder().decode(bytes)))?.draft);
  } catch {
    return null;
  }
}

/**
 * The draft of an opened copy. `from`: the identity its message was saved from, when the one it names is not the
 * user's any more. An encrypted draft of another program has no `plimail-draft.json`: its text and its files are taken.
 */
export function openedDraft(
  m: Message,
  opened: Opened,
  from: string,
  identities: readonly string[],
): ComposeDraft {
  const pointer: DraftPointer = {
    uid: Number(m.uid),
    folder: m.folder,
    accountId: m.account_id,
    encrypted: true,
  };
  const part = opened.attachments.find((a) => a.filename === FILE);
  const s = part ? stateOf(part.bytes) : null;
  if (!s) {
    const body = { html: null, text: opened.text, bccAddresses: [] } as unknown as Body;
    const attachments = opened.attachments.map((a) => ({
      id: uuid(),
      filename: a.filename,
      contentType: a.mimeType,
      size: a.bytes.length,
      content: base64(a.bytes),
    }));
    return { ...savedDraftOf(m, body, from, attachments), pointer, encrypt: true };
  }
  const named = str(s.from);
  const font = record(s.font);
  return {
    ...emptyDraft(named && identities.includes(named) ? named : from),
    to: recipients(s.to),
    cc: recipients(s.cc),
    bcc: recipients(s.bcc),
    subject: str(s.subject) ?? '',
    html: str(s.html) ?? '',
    text: str(s.text) ?? '',
    attachments: files(s.attachments),
    reply: replyOf(s.reply),
    pointer,
    signature: s.signature === 'off' || s.signature === 'inText' ? s.signature : 'auto',
    priority: s.priority === 'high' || s.priority === 'low' ? s.priority : 'normal',
    readReceipt: s.readReceipt === true,
    ...(font
      ? {
          font: Object.fromEntries(
            (['family', 'size', 'color'] as const).flatMap((k) => {
              const value = str(font[k]);
              return value !== undefined ? [[k, value]] : [];
            }),
          ),
        }
      : {}),
    sign: s.sign === true,
    encrypt: true,
  };
}

function base64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
