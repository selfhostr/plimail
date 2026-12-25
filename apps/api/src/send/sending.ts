// The send side as the routes use it: identity, forwarded content, the SMTP transport of an account,
// the bookkeeping `@plimail/smtp` asks for, and the objects that live as long as the process (outbox,
// held sends, scheduled sender). Behaviour: specs/api/mail-send.md, "Shared behaviour".
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import type { WsServerEvent } from '@plimail/contract';
import {
  type Database,
  decrypt,
  isBlockedAddress,
  isMetadataAddress,
  type Logger,
  memoryShare,
  SharedBudget,
} from '@plimail/core';
import { PGP_ENCRYPTED_SNIPPET, sanitizeComposeBody } from '@plimail/mime';
import {
  accountTransportOptions,
  type BuildOptions,
  type BuiltMessage,
  buildMessage,
  contentKey,
  type DeliverDeps,
  type Delivery,
  type DraftBookkeeping,
  type DraftDeps,
  type DraftPointer,
  type FailoverOptions,
  forwardedMessageAttachment,
  type HtmlTools,
  type Identity,
  isOAuthProvider,
  MAX_ATTACHMENT_BYTES,
  type OAuthTokenSource,
  Outbox,
  type OutgoingAttachment,
  type ScheduledSender,
  type SendBookkeeping,
  SendError,
  type SendInput,
  SMTP_DISABLED_CODE,
  SMTP_DISABLED_TEXT,
  type SmtpAccount,
  type SmtpSend,
  sendWithOAuthRetry,
  sendWithRetry,
  sentRowMeta,
  serverAutoSavesSent,
  singleUid,
  smtpDisabled,
  uploadedBytes,
  withoutBcc,
} from '@plimail/smtp';
import { scrubEmails } from '../logging.ts';
import { sendAccessToken } from '../oauth/sendToken.ts';
import { autocryptHeaderFor } from '../pgp/autocrypt.ts';
import { sanitizeSignatureHtml } from '../signatureHtml.ts';
import type { EngineRef, SendMailbox } from './engineMailbox.ts';
import { htmlTools, remoteOnly } from './html.ts';
import { sniffImage } from './images.ts';
import { PgIdempotencyKeys } from './pgIdempotency.ts';
import { renderPgpMime } from './pgpMime.ts';
import { sealOf } from './seal.ts';
import type { AccountRow, MessageRow, SendStore } from './store.ts';
import { freeUploads } from './uploads.ts';

export const MAILER = 'Plimail';

const MB = 1024 * 1024;

/**
 * Messages being sent or waiting out their undo time: an eighth of the memory, a third of it for one user. On a
 * machine of 3 GB or more that is 100 MB, four messages with 25 MB of files each, the most a message may carry; two
 * of them on the smallest. A message of the largest size always passes when nothing else is being sent.
 */
export const SENDING_MEMORY = { part: 0.125, min: 128 * MB, max: 300 * MB, minPerOwner: 60 * MB };
const LARGEST_MESSAGE = 80 * MB;

/** Opens the SMTP side of an account. Tests replace it with a fake transport. */
export type SmtpConnector = (account: AccountRow) => Promise<SmtpSend>;

export type SendServices = {
  store: SendStore;
  mailbox: SendMailbox;
  smtp: SmtpConnector;
  outbox: Outbox;
  /** What a delivery needs after SMTP (shared by the outbox and the scheduled sender). */
  deliver: DeliverDeps;
  html: HtmlTools;
  /** The instance ENCRYPTION_KEY (scheduled payloads, undo tokens). */
  key: string;
  /** Postgres, for scheduled messages; null where there is none (unit tests): those routes answer 503. */
  db: Database | null;
  /** Started by main.ts; null in tests. */
  scheduler: ScheduledSender | null;
  /** In-flight locks: reactions (60 s) and read receipts. */
  locks: Map<string, number>;
  /** The messages in memory, from before their files are read until they are sent, failed or undone. */
  memory: SharedBudget;
  now: () => number;
};

/** Pushes a frame to the user's tabs. */
export type Push = (userId: string, event: WsServerEvent) => void;

// ── Locks ───────────────────────────────────────────────────────────────────

/** Takes `key` for `ms`; false while someone holds it. */
export function takeLock(svc: SendServices, key: string, ms: number): boolean {
  const now = svc.now();
  const until = svc.locks.get(key);
  if (until !== undefined && until > now) return false;
  svc.locks.set(key, now + ms);
  if (svc.locks.size > 10_000) for (const [k, u] of svc.locks) if (u <= now) svc.locks.delete(k);
  return true;
}

export const freeLock = (svc: SendServices, key: string) => svc.locks.delete(key);

// ── Identity ────────────────────────────────────────────────────────────────

type WarnLog = { warn(obj: object, msg: string): void };

const SIGNATURE_IMAGE_RE =
  /^\s*\/api\/signature-images\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?=[?#]|\s*$)/i;
// Sanitizer output only (see html.ts): attributes are double-quoted, `>` inside them is an entity.
const IMG_TAG_RE = /<img\b[^>]*>/gi;
const SRC_RE = /(\ssrc=)"([^"]*)"/i;

/** As the upload quota: no message names more distinct signature images than a user may keep. */
export const MAX_INLINED_IMAGES = 50;
/**
 * The `data:` text one piece of HTML (signature, body or quote) may grow by. Every occurrence counts,
 * so a body repeating one image a thousand times cannot blow up memory; buildMessage then sends each
 * distinct image once, whatever the number of references.
 */
export const MAX_INLINED_CHARS = 8 * 1024 * 1024;

/**
 * On sanitized HTML: each `<img>` showing one of the user's uploaded signature images gets the bytes as
 * a `data:` URI (buildMessage turns it into a cid: part): recipients never load anything from this
 * server. An image the user no longer has, past the 50 distinct images, or past the size budget is
 * dropped, with a warning.
 */
export async function inlineSignatureImages(
  store: SendStore,
  userId: string,
  html: string | null,
  log?: WarnLog,
): Promise<string | null> {
  if (!html?.includes('/api/signature-images/')) return html;
  const idOf = (tag: string) => SIGNATURE_IMAGE_RE.exec(SRC_RE.exec(tag)?.[2] ?? '')?.[1]?.toLowerCase();
  const ids = new Set<string>();
  for (const tag of html.match(IMG_TAG_RE) ?? []) {
    const id = idOf(tag);
    if (id && ids.size < MAX_INLINED_IMAGES) ids.add(id);
  }
  if (!ids.size) return html;
  const found = new Map(
    (await store.signatureImages(userId, [...ids])).map((r) => [
      r.id.toLowerCase(),
      `data:${r.contentType};base64,${r.data.toString('base64')}`,
    ]),
  );
  let budget = MAX_INLINED_CHARS;
  let overBudget = 0;
  const out = html.replace(IMG_TAG_RE, (tag) => {
    const id = idOf(tag);
    if (!id) return tag;
    const uri = found.get(id);
    if (!uri) {
      log?.warn({ imageId: id }, 'signature image missing; left out of the message');
      return '';
    }
    if (uri.length > budget) {
      overBudget++;
      return '';
    }
    budget -= uri.length;
    return tag.replace(SRC_RE, `$1"${uri}"`);
  });
  if (overBudget) log?.warn({ dropped: overBudget }, 'signature images over the size budget; left out');
  return out;
}

/**
 * The composer's HTML (body and quote) as it may leave the server: sanitized, an uploaded signature
 * image it carries (a signature pasted or kept in the text, as a draft reopened from IMAP has it) inlined
 * as for the signature, then `remoteOnly`: recipients and the Drafts folder never get a Plimail URL.
 * buildMessage sanitizes it again (a no-op on this output) and turns the data: images into cid: parts.
 */
export async function inlineComposeImages<
  T extends { body: string; bodyIsHtml: boolean; quotedBodyHtml: string | undefined },
>(store: SendStore, userId: string, input: T, log?: WarnLog): Promise<T> {
  const fix = async (html: string) =>
    remoteOnly((await inlineSignatureImages(store, userId, sanitizeComposeBody(html), log)) ?? '');
  const body = input.bodyIsHtml && input.body ? await fix(input.body) : input.body;
  const quotedBodyHtml = input.quotedBodyHtml ? await fix(input.quotedBodyHtml) : input.quotedBodyHtml;
  if (body === input.body && quotedBodyHtml === input.quotedBodyHtml) return input;
  return { ...input, body, quotedBodyHtml };
}

export type ResolvedIdentity = { account: AccountRow; identity: Identity; aliasId: string | null };

/**
 * From: the account, or the alias named when it is the account's. `strictAlias` (scheduled) answers
 * 404 for an alias that is not; send falls back on the account silently. `signature`: undefined reads
 * the stored one, null is none, a string is sanitized and used instead.
 */
export async function resolveIdentity(
  svc: SendServices,
  userId: string,
  input: { accountId: string; aliasId?: string | undefined; editedSignature?: string | null | undefined },
  opts: { strictAlias?: boolean; log?: Logger; inlineImages?: boolean } = {},
): Promise<ResolvedIdentity> {
  const [account, prefs] = await Promise.all([
    svc.store.account(userId, input.accountId),
    svc.store.preferences(userId),
  ]);
  if (!account) throw new SendError(404, 'Account not found');
  let fromName = account.sender_name || account.name;
  let fromEmail = account.email_address;
  let replyTo: string | null = null;
  let stored = account.signature;
  let aliasId: string | null = null;
  if (input.aliasId) {
    const alias = await svc.store.alias(userId, account.id, input.aliasId);
    if (alias) {
      aliasId = alias.id;
      fromName = alias.name;
      fromEmail = alias.email;
      replyTo = alias.reply_to || null;
      if (alias.signature !== null) stored = alias.signature;
    } else if (opts.strictAlias) {
      throw new SendError(404, 'Alias not found');
    }
  }
  // Stored or edited, the signature is sanitized (only https, data: and uploaded images stay), its
  // uploaded images are inlined within the budget, and nothing local is left (remoteOnly).
  const prepare = async (html: string | null) => {
    if (!html) return null;
    const clean = sanitizeSignatureHtml(html);
    const inlined =
      opts.inlineImages === false ? clean : await inlineSignatureImages(svc.store, userId, clean, opts.log);
    return remoteOnly(inlined ?? '') || null;
  };
  const signature = await prepare(input.editedSignature === undefined ? stored : input.editedSignature);
  return {
    account,
    aliasId,
    identity: {
      fromName,
      fromEmail,
      replyTo,
      signature: signature || null,
      plaintextEmail: prefs.plaintextEmail === true,
    },
  };
}

// ── Forwarded content ───────────────────────────────────────────────────────

export function refOf(row: MessageRow): EngineRef {
  return {
    accountId: row.account_id,
    folder: row.folder,
    uid: row.uid,
    messageId: row.message_id,
    ...(row.uid_validity !== null ? { uidValidity: row.uid_validity } : {}),
  };
}

async function inBatches<T, R>(items: T[], size: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += size)
    out.push(...(await Promise.all(items.slice(i, i + size).map(fn))));
  return out;
}

/** The `part` of a forwarded attachment that names the whole original, attached as message/rfc822. */
export const WHOLE_MESSAGE_PART = 'rfc822';

/** At most this many whole messages per send or draft, `forwardedMessages` and `part: 'rfc822'` together. */
const MAX_FORWARDED_MESSAGES = 20;

/**
 * What the database knows of a message's raw size: the decoded sizes of its stored attachments. There is no
 * `messages.size` column and the engine gives no RFC822.SIZE, so this is a floor (the source is larger:
 * base64, headers, bodies); enough to refuse an obviously too large forward before fetching a byte.
 */
export function knownRawFloor(row: Pick<MessageRow, 'attachments'>): number {
  return row.attachments.reduce((n, a) => n + (Number(a.size) > 0 ? Number(a.size) : 0), 0);
}

/**
 * Whole-message fetches of a user, one at a time: each holds a raw source in memory, so parallel sends or
 * draft saves of one user forwarding large messages wait for each other instead of loading them together.
 * Per process, keyed by user id; the tail of each user's chain is dropped once it settles.
 */
const rawFetchTails = new Map<string, Promise<unknown>>();

export async function oneRawFetchAtATime<T>(userId: string, fn: () => Promise<T>): Promise<T> {
  const before = rawFetchTails.get(userId) ?? Promise.resolve();
  const mine = before.then(fn, fn);
  const tail = mine.catch(() => {});
  rawFetchTails.set(userId, tail);
  try {
    return await mine;
  } finally {
    if (rawFetchTails.get(userId) === tail) rawFetchTails.delete(userId);
  }
}

/**
 * Forwarded parts (four at a time) and whole messages, fetched from the mail server, within 25 MB
 * together with the uploads. Everything is looked up first and checked against what the database knows of
 * its size (the declared part sizes, the attachment sizes of a whole message) before any fetch; then each
 * fetched part or source counts as it arrives. A forwarded attachment with `part: 'rfc822'` is the whole
 * message, as in `forwardedMessages`; whole messages are fetched one after the other, one at a time per user.
 */
export async function resolveForwarded(
  svc: SendServices,
  userId: string,
  input: Pick<SendInput, 'attachments' | 'forwardedAttachments' | 'forwardedMessages'>,
): Promise<{ parts: OutgoingAttachment[]; messages: OutgoingAttachment[] }> {
  let total = uploadedBytes(input.attachments);
  const tooBig = () => new SendError(400, 'Total attachment size exceeds 25 MB');
  const fetchFailed = (what: string) => (err: unknown) => {
    if (err instanceof SendError) throw err;
    throw new SendError(502, what);
  };

  const whole = new Set(input.forwardedMessages);
  const partRefs = input.forwardedAttachments.filter((f) => {
    if (f.part !== WHOLE_MESSAGE_PART) return true;
    whole.add(f.messageId);
    return false;
  });
  if (whole.size > MAX_FORWARDED_MESSAGES) {
    throw new SendError(400, `Too many forwarded messages (max ${MAX_FORWARDED_MESSAGES})`);
  }

  const wanted = await Promise.all(
    partRefs.map(async (f) => {
      const row = await svc.store.message(userId, f.messageId);
      if (!row) throw new SendError(404, 'Forwarded message not found');
      const meta = row.attachments.find((a) => (a.partId ?? a.part) === f.part);
      // An inline image the original shows is not in its attachment list: its bytes count once fetched.
      if (!meta && !f.contentId) throw new SendError(404, 'Attachment not found in message');
      total += Number(meta?.size) || 0;
      const filename = meta?.filename || (f.contentId ? 'image' : 'attachment');
      return { row, part: f.part, filename, contentId: f.contentId };
    }),
  );
  // The same message asked twice is attached once.
  const wholeRows: MessageRow[] = [];
  for (const id of whole) {
    const row = await svc.store.message(userId, id);
    if (!row) throw new SendError(404, 'Forwarded message not found');
    total += knownRawFloor(row);
    wholeRows.push(row);
  }
  if (total > MAX_ATTACHMENT_BYTES) throw tooBig();
  total = uploadedBytes(input.attachments);

  const parts = await inBatches(wanted, 4, async (w) => {
    const got = await svc.mailbox
      .fetchPart(refOf(w.row), w.part)
      .catch(fetchFailed(`Could not fetch attachment: ${w.filename}`));
    if (!got) throw new SendError(502, `Could not fetch attachment: ${w.filename}`);
    return { w, got };
  });
  const partAttachments = parts.map(({ w, got }): OutgoingAttachment => {
    total += got.data.length;
    if (total > MAX_ATTACHMENT_BYTES) throw tooBig();
    const contentType = got.contentType || 'application/octet-stream';
    const out: OutgoingAttachment = {
      filename: w.filename,
      // An attached message forwarded on (a .eml inside the original) loses its Bcc too, as a whole message does.
      content: /^message\/rfc822\b/i.test(contentType)
        ? withoutBcc(Buffer.from(got.data))
        : Buffer.from(got.data),
      contentType,
    };
    // Only a picture the reader can show goes inline under its Content-ID; anything else is a plain file,
    // and the quote's reference to it is dropped when the message is built.
    const image = w.contentId ? sniffImage(got.data) : null;
    if (!image || !w.contentId) return out;
    const filename = w.filename === 'image' ? `image.${image.slice('image/'.length)}` : w.filename;
    return { ...out, filename, contentType: image, contentDisposition: 'inline', cid: w.contentId };
  });

  const messages: OutgoingAttachment[] = [];
  for (const row of wholeRows) {
    // What is left of the 25 MB must still hold this message's floor, or it is not fetched at all.
    if (total + knownRawFloor(row) > MAX_ATTACHMENT_BYTES) throw tooBig();
    const raw = await oneRawFetchAtATime(userId, () =>
      svc.mailbox.fetchRaw(refOf(row)).catch(fetchFailed('Could not fetch the forwarded message')),
    );
    if (!raw?.length) throw new SendError(502, 'Could not fetch the forwarded message');
    total += raw.length;
    if (total > MAX_ATTACHMENT_BYTES) throw tooBig();
    // A view on the fetched bytes, not a copy: a large source is held once.
    messages.push(
      forwardedMessageAttachment(row.subject, Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength)),
    );
  }
  return { parts: partAttachments, messages };
}

// ── SMTP transport ──────────────────────────────────────────────────────────

const STANDARD_SMTP_PORTS = new Set([25, 465, 587]);

/** What the connector can be given besides the store: OAuth tokens (main.ts) and, in tests, the transport. */
export type SmtpConnectorOptions = {
  /** Access tokens of OAuth accounts (oauth/tokens.ts). Without it an OAuth account answers 502. */
  tokens?: OAuthTokenSource;
  createTransport?: FailoverOptions['createTransport'];
  /** Resolves the A and AAAA records of the SMTP host; tests inject it so they never touch the network. */
  lookup?: (host: string) => Promise<string[]>;
  /** Bound of the host resolution; default 15 s (INV-18). Tests shrink it. */
  resolveTimeoutMs?: number;
};

/** The account columns the connector reads: the transport's, and the id for OAuth tokens and logs. */
export type SmtpConnectorAccount = SmtpAccount & { id: string };

/** Host resolution bound (INV-18); a hang answers like a name that does not resolve. */
const RESOLVE_TIMEOUT_MS = 15_000;

const systemLookup = async (host: string) => (await lookup(host, { all: true })).map((a) => a.address);

/**
 * The real connector: admin connection policy, resolved addresses, retry and failover of `@plimail/smtp`.
 * The host is resolved once, every address is checked, and nodemailer connects to those checked addresses
 * (the name only as TLS servername): a DNS answer that changes between the check and the connection is
 * never followed. Every SMTP session the API opens with a user's account goes through here, the calendar
 * invitations included.
 */
export function smtpConnector(
  store: Pick<SendStore, 'connectionPolicy'>,
  key: string,
  env: { SMTP_EHLO_NAME?: string; APP_URL?: string },
  log: Logger,
  opts: SmtpConnectorOptions = {},
): (account: SmtpConnectorAccount) => Promise<SmtpSend> {
  const resolve = opts.lookup ?? systemLookup;
  return async (account) => {
    // First: with sending off (SMTP_DISABLED), no host is looked up, no credential decrypted and no
    // OAuth token refreshed.
    if (smtpDisabled()) throw new SendError(503, SMTP_DISABLED_TEXT, SMTP_DISABLED_CODE);
    const policy = await store.connectionPolicy();
    const host = account.smtp_host?.trim();
    if (!host) throw new SendError(400, 'This account has no SMTP server configured');
    const tokens = isOAuthProvider(account.oauth_provider) ? opts.tokens : undefined;
    // Before the message is built: a sign-in that must be renewed pauses a scheduled send (prepare phase).
    const accessToken = tokens ? await sendAccessToken(tokens, account.id) : undefined;
    const build = (to: string[]) =>
      accountTransportOptions(
        account,
        { ...policy, addresses: to },
        (v) => decrypt(v, key),
        env,
        host,
        accessToken,
      );
    // Refuses what needs no address before any lookup.
    const port = Number(build([]).port);
    const refused = (message: string) => Object.assign(new SendError(403, message), { hostRefused: true });
    if (!policy.allowNonstandardPorts && !STANDARD_SMTP_PORTS.has(port)) {
      throw refused('This SMTP port is not allowed: admin must enable "Allow non-standard ports"');
    }
    let addresses: string[];
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      addresses = isIP(host)
        ? [host]
        : await Promise.race([
            resolve(host),
            new Promise<never>((_, reject) => {
              timer = setTimeout(
                () => reject(new Error('host resolution timeout')),
                opts.resolveTimeoutMs ?? RESOLVE_TIMEOUT_MS,
              );
            }),
          ]);
    } catch {
      throw new SendError(502, 'Could not connect to the mail server. Check your SMTP settings.');
    } finally {
      clearTimeout(timer);
    }
    // No address: never let nodemailer resolve the name again on its own (sendWithRetry falls back to it).
    if (addresses.length === 0) {
      throw new SendError(502, 'Could not connect to the mail server. Check your SMTP settings.');
    }
    if (!policy.allowPrivateHosts && addresses.some(isBlockedAddress)) {
      throw refused('This SMTP server is on a private network: admin must enable "Allow private hosts"');
    }
    if (addresses.some(isMetadataAddress)) throw refused('This SMTP server address is not allowed');
    const options = build(addresses);
    const failover: FailoverOptions = {
      addresses,
      host,
      options,
      ...(opts.createTransport ? { createTransport: opts.createTransport } : {}),
      onRetry: (info) =>
        log.warn({ accountId: account.id, ...info, error: scrubEmails(info.error) }, 'smtp retry'),
    };
    // An OAuth token the server rejects at AUTH is refreshed once and the send tried once more.
    if (tokens)
      return (mail, on) =>
        sendWithOAuthRetry(mail, { ...failover, ...on }, () => sendAccessToken(tokens, account.id, true));
    return (mail, on) => sendWithRetry(mail, { ...failover, ...on });
  };
}

// ── Bookkeeping ─────────────────────────────────────────────────────────────

export function draftsChanged(push: Push, userId: string, accountId: string): void {
  push(userId, { type: 'drafts_changed', accountId });
  push(userId, { type: 'folder_counts', accountId });
}

/**
 * Whether the draft at `ref` is encrypted: by the marker of its row, else (no snippet yet) by its headers on the
 * server. Throws when neither can be read, rather than let a draft nobody read be replaced.
 */
export async function isEncryptedDraft(
  store: SendStore,
  mailbox: SendMailbox,
  ref: { accountId: string; folder: string; uid: number; messageId: string | null },
): Promise<boolean> {
  const snippet = await store.rowSnippet(ref.accountId, ref.folder, ref.uid);
  if (typeof snippet === 'string') return snippet === PGP_ENCRYPTED_SNIPPET;
  const { block } = await mailbox.fetchHeadersAndFlags(ref);
  return /^content-type:\s*multipart\/encrypted\b/im.test(Buffer.from(block).toString('latin1'));
}

/** The draft checks of a save replacing its copy, then the guarded expunge. Never throws. */
export async function deleteSentDraft(
  store: SendStore,
  mailbox: SendMailbox,
  push: Push,
  log: Logger,
  userId: string,
  draft: DraftPointer,
): Promise<void> {
  const uid = singleUid(draft.uid);
  const { folder, accountId } = draft;
  if (uid === null || typeof folder !== 'string' || typeof accountId !== 'string') {
    if (draft.uid !== undefined && draft.uid !== null)
      log.error({}, 'sent draft: not a single uid in a folder; kept');
    return;
  }
  if (!(await store.account(userId, accountId)) || !(await store.isDraftsFolder(accountId, folder))) {
    log.error({ accountId, folder }, 'sent draft: not in a Drafts folder of the user; kept');
    return;
  }
  const messageId = await store.rowMessageId(accountId, folder, uid);
  if (!messageId) {
    log.error({ accountId, folder, uid }, 'sent draft: no local row with a Message-ID; kept');
    return;
  }
  if (
    draft.encrypted !== true &&
    (await isEncryptedDraft(store, mailbox, { accountId, folder, uid, messageId }))
  ) {
    log.info({ accountId, folder, uid }, 'sent draft: encrypted, and the client did not read it; kept');
    return;
  }
  const outcome = await mailbox.removeIfMessageId({ accountId, folder, uid, messageId });
  if (outcome === 'mismatch') {
    log.error({ accountId, folder, uid }, 'sent draft: the uid now holds another message; kept');
    return;
  }
  await store.deleteRow(accountId, folder, uid);
  draftsChanged(push, userId, accountId);
}

/** The IMAP keywords a reply, a reply to all and a forward leave on the original. */
export const HANDLED_FLAGS = {
  reply: ['\\Answered'],
  replyAll: ['\\Answered', '$ReplyAll'],
  forward: ['$Forwarded'],
} as const;

/** The row fields (`is_answered`, ...) each handled flag stands for, for the `message_flags` event. */
const HANDLED_FIELD = {
  '\\Answered': 'is_answered',
  $ReplyAll: 'is_replied_all',
  $Forwarded: 'is_forwarded',
} as const;

/**
 * Flags the user's own message as answered or forwarded, once the mail left. `\Answered` is a system flag;
 * a keyword (`$ReplyAll`, `$Forwarded`) is stored only where the folder's PERMANENTFLAGS can keep it. Only the
 * flags the server kept go into the row's synced flags and a `message_flags` event, so the list and the reader show
 * them before the next sync. A message that is not theirs is left alone; never throws.
 */
export async function markHandled(
  store: SendStore,
  mailbox: SendMailbox,
  push: Push,
  log: Logger,
  userId: string,
  handled: { messageId: string; kind: keyof typeof HANDLED_FLAGS },
): Promise<void> {
  try {
    const row = await store.message(userId, handled.messageId);
    if (!row) return;
    const ref = refOf(row);
    const kept: Array<keyof typeof HANDLED_FIELD> = [];
    for (const flag of HANDLED_FLAGS[handled.kind]) {
      // Only what the server took goes into the row and the event: a ref the engine refused or found gone
      // (UIDVALIDITY changed, message expunged) stored nothing, and the next sync brings the truth.
      if (flag === '\\Answered') {
        if (!(await mailbox.addFlag(ref, flag))) {
          // Gone from its UID: `$ReplyAll` alone would say nothing true either.
          log.info({}, 'original: no message at its UID any more, nothing marked');
          return;
        }
        kept.push(flag);
      } else if (await mailbox.addKeyword(ref, flag)) kept.push(flag);
      else log.info({ flag }, 'original: the server does not keep this keyword here');
    }
    if (kept.length === 0) return;
    await store.addRowFlags(row.id, kept);
    const change: Record<string, unknown> = { id: row.id };
    for (const flag of kept) change[HANDLED_FIELD[flag]] = true;
    push(userId, { type: 'message_flags', accountId: row.account_id, changes: [change as { id: string }] });
  } catch (err) {
    log.warn({ err: scrubEmails(String(err)) }, 'original not marked as answered');
  }
}

export function sendBookkeeping(
  store: SendStore,
  mailbox: SendMailbox,
  push: Push,
  log: Logger,
  db: Database | null = null,
): SendBookkeeping {
  return {
    sentFolder: (accountId) => store.sentFolder(accountId),
    writeSentRow: (accountId, folder, uid, meta) => store.writeSentRow(accountId, folder, uid, meta),
    deleteSentDraft: (userId, draft) => deleteSentDraft(store, mailbox, push, log, userId, draft),
    ...(db ? { freeUploads: (userId, ids) => freeUploads(db, userId, ids) } : {}),
    learnRecipients: (userId, addresses, at) => store.learnRecipients(userId, addresses, at),
    recordSeal: (userId, built) => store.recordSeal(userId, sealOf(built)),
    markHandled: (userId, handled) => markHandled(store, mailbox, push, log, userId, handled),
  };
}

export function draftDeps(svc: SendServices, push: Push, log: Logger): DraftDeps {
  const { store } = svc;
  const drafts: DraftBookkeeping = {
    draftsFolder: (a) => store.draftsFolder(a),
    isDraftsFolder: (a, f) => store.isDraftsFolder(a, f),
    ownsAccount: async (userId, accountId) => (await store.account(userId, accountId)) !== null,
    rowMessageId: (a, f, u) => store.rowMessageId(a, f, u),
    isEncrypted: (accountId, folder, uid, messageId) =>
      isEncryptedDraft(store, svc.mailbox, { accountId, folder, uid, messageId }),
    writeDraftRow: (a, f, u, d) => store.writeDraftRow(a, f, u, d),
    deleteRow: (a, f, u) => store.deleteRow(a, f, u),
    changed: (userId, accountId) => draftsChanged(push, userId, accountId),
  };
  return { mailbox: svc.mailbox, drafts, html: svc.html, log, mailer: MAILER, renderPgp: renderPgpMime };
}

// ── Building a delivery ─────────────────────────────────────────────────────

/** The Gmail provider profile of the IMAP side, as far as the account row tells. */
export const googleImap = (a: AccountRow & { imap_host?: string | null }) =>
  /(^|\.)(gmail|googlemail)\.com$/i.test(a.imap_host ?? '') || a.oauth_provider === 'google';

/**
 * The Autocrypt header (specs/api/mail-send.md#autocrypt) when the user has a usable key for the From address:
 * on the message as sent and as filed in Sent, outside the encryption of an OpenPGP message. Folded already,
 * so nodemailer takes it as it is. A key it cannot use leaves the header out, never the message.
 */
export async function addAutocrypt(svc: SendServices, userId: string, built: BuiltMessage): Promise<void> {
  if (!svc.db) return;
  const warn = (err: unknown, msg: string) => svc.deliver.log?.warn({ err: scrubEmails(String(err)) }, msg);
  // Whatever goes wrong here (preferences, the key lookup, the header itself) leaves the header out, never
  // the message.
  try {
    const prefs = await Promise.resolve()
      .then(() => svc.store.preferences(userId))
      .catch((err: unknown) => {
        warn(err, 'autocrypt: preferences not read');
        return { pgpAutoKeys: false };
      });
    const value = await autocryptHeaderFor(svc.db, userId, built.envelope.from, prefs ?? {}, {
      onError: (err) => warn(err, 'autocrypt: header left out'),
    });
    if (value === null) return;
    const headers = built.mail.headers;
    if (headers !== undefined && (Array.isArray(headers) || typeof headers !== 'object')) return;
    built.mail.headers = { ...headers, Autocrypt: { prepared: true, value } };
  } catch (err) {
    warn(err, 'autocrypt: header left out');
  }
}

/** Builds the message for `input` from `identity` and opens the account's SMTP side. */

export async function prepareDelivery(
  svc: SendServices,
  userId: string,
  resolved: ResolvedIdentity,
  input: SendInput,
  extra: OutgoingAttachment[],
  options: BuildOptions = {},
): Promise<Delivery> {
  const send = await svc.smtp(resolved.account);
  const ready = await inlineComposeImages(svc.store, userId, input, svc.deliver.log);
  const built = buildMessage(ready, resolved.identity, svc.html, extra, { mailer: MAILER, ...options });
  await addAutocrypt(svc, userId, built);
  const text = typeof built.mail.text === 'string' ? built.mail.text : '';
  // An encrypted message: the headers are the message's own, the body is the browser's ciphertext, so the
  // text of this message (empty: it was never sent here) is not what the Sent row shows.
  const delivered: BuiltMessage = input.pgp
    ? {
        ...built,
        mail: { raw: await renderPgpMime(built.mail, input.pgp), envelope: built.envelope },
      }
    : built;
  return {
    userId,
    accountId: resolved.account.id,
    built: delivered,
    send,
    serverAutoSaves: serverAutoSavesSent(resolved.account, googleImap(resolved.account)),
    ...(input.handled ? { handled: input.handled } : {}),
    // Inline images of the quote are not attachments, as for a received message.
    sentMeta: sentRowMeta(
      built,
      text,
      input.attachments.length > 0 || extra.some((a) => !(a.cid && a.contentDisposition === 'inline')),
    ),
  };
}

export type CreateSendServicesOptions = {
  store: SendStore;
  mailbox: SendMailbox;
  smtp: SmtpConnector;
  key: string;
  push: Push;
  log: Logger;
  db?: Database | null;
  html?: HtmlTools;
  now?: () => number;
  later?: DeliverDeps['later'];
};

export function createSendServices(o: CreateSendServicesOptions): SendServices {
  const now = o.now ?? Date.now;
  const deliver: DeliverDeps = {
    mailbox: o.mailbox,
    bookkeeping: sendBookkeeping(o.store, o.mailbox, o.push, o.log, o.db ?? null),
    log: o.log,
    ...(o.later ? { later: o.later } : {}),
  };
  return {
    store: o.store,
    mailbox: o.mailbox,
    smtp: o.smtp,
    // With Postgres the idempotency keys outlive a restart (a deploy between two retries of the app).
    outbox: new Outbox(deliver, {
      now,
      contentKey: contentKey(o.key),
      ...(o.db ? { idempotency: new PgIdempotencyKeys(o.db) } : {}),
    }),
    deliver,
    html: o.html ?? htmlTools,
    key: o.key,
    db: o.db ?? null,
    scheduler: null,
    locks: new Map(),
    memory: new SharedBudget({
      what: 'messages being sent',
      ...memoryShare(SENDING_MEMORY),
      alone: LARGEST_MESSAGE,
      small: 64 * 1024,
    }),
    now,
  };
}
