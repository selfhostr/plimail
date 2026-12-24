// The reading pane: body, headers, Bcc, attachments, ZIP and raw source (specs/api/mail-read.md).
// The body comes from Postgres when stored, else from the engine, then is sanitized and stored.
import { deflateRawSync } from 'node:zlib';
import { type MessageRef, senderState } from '@plimail/contract';
import type { Database } from '@plimail/core';
import {
  blockRemoteImages,
  bodyToStore,
  checkInlineSize,
  describeInlineImages,
  detectInlinePgp,
  dropLocalImageRefs,
  expandInlineImages,
  fillInlineImages,
  holdInlineImages,
  type InlineImage,
  InlineImagesTooLarge,
  inlineHashesOf,
  isCompactBody,
  isStoredBody,
  keepBodySettled,
  loadInlineImages,
  MISSING_IMAGE,
  needsCidRefetch,
  needsImageRefetch,
  PGP_ENCRYPTED_SNIPPET,
  parseHeadersOnly,
  pgpBodyKind,
  proxyRemoteImages,
  sanitizeEmail,
  splitDarkScheme,
  storeBody,
  stripTrackingLinks,
  trackerImageCount,
  withoutCidMarker,
} from '@plimail/mime';
import { sql } from 'kysely';
import type { MailOps } from './engine.ts';
import { type ImageSigner, sniffImageType } from './imageProxy.ts';
import { type InlineImageSigner, type InlineImageUrl, inlineImageUrl } from './inlineImageUrls.ts';
import { paintsItsOwnColors } from './render.ts';
import { FOLDER_UID_VALIDITY, IN_JUNK, IS_DRAFT, refOf } from './store.ts';

export const BODY_FETCH_TIMEOUT_MS = 40_000;
export const MAX_ATTACHMENT_BYTES = 50 * 1024 * 1024;
export const MAX_ZIP_BYTES = 150 * 1024 * 1024;
export const MAX_ZIP_FILES = 100;
/** Largest message source `.eml` download: the ZIP budget (Exchange Online's own ceiling is 150 MB). */
export const MAX_RAW_BYTES = MAX_ZIP_BYTES;

export class FetchTimeoutError extends Error {
  override name = 'FetchTimeoutError';
}

export function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new FetchTimeoutError(`timed out after ${ms} ms`)), ms);
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

export type BodyRow = {
  id: string;
  account_id: string;
  folder: string;
  uid: string;
  message_id: string | null;
  subject: string | null;
  snippet: string | null;
  from_email: string | null;
  /** As stored: its images are references (`plimail-inline:`), which `serveBody` puts back. */
  body_html: string | null;
  body_text: string | null;
  attachments: unknown;
  bcc_addresses: unknown;
  sender_email: string | null;
  sender_verified?: boolean | null;
  sender_failed?: boolean | null;
  /** Has the headers of a mailing list or of bulk mail. */
  is_bulk?: boolean | null;
  sender_name: string | null;
  forwarded_from_email: string | null;
  forwarded_from_name: string | null;
  forwarded_via: string | null;
  to_addresses: unknown;
  cc_addresses: unknown;
  reply_to: unknown;
  from_name: string | null;
  date: Date | null;
  in_reply_to: string | null;
  thread_references: string | null;
  /** The folder's UIDVALIDITY, null when unknown (see `refOf`). */
  uid_validity: string | null;
  /** Drafts are never repaired. */
  is_draft: boolean;
  in_junk?: boolean;
  /** The images `body_html` names, once read (`withBodyImages`) or just fetched. */
  inline_images?: ReadonlyMap<string, InlineImage>;
  /** Those served by URL (`withBodyImages` with a signer): the table holds them, their bytes are not read. */
  inline_urls?: ReadonlyMap<string, InlineImageUrl>;
};

/** The user's message (deleted rows included: a deleted row that is still the user's is served). */
export async function bodyRow(db: Database, userId: string, id: string): Promise<BodyRow | undefined> {
  const row = await db
    .selectFrom('messages as m')
    .innerJoin('email_accounts as a', 'a.id', 'm.account_id')
    .select([
      'm.id',
      'm.account_id',
      'm.folder',
      'm.uid',
      'm.message_id',
      'm.subject',
      'm.snippet',
      'm.from_email',
      'm.from_name',
      'm.body_html',
      'm.body_text',
      'm.attachments',
      'm.bcc_addresses',
      'm.sender_email',
      'm.sender_verified',
      'm.sender_failed',
      'm.is_bulk',
      'm.sender_name',
      'm.forwarded_from_email',
      'm.forwarded_from_name',
      'm.forwarded_via',
      'm.to_addresses',
      'm.cc_addresses',
      'm.reply_to',
      'm.date',
      'm.in_reply_to',
      'm.thread_references',
    ])
    .select([sql<boolean>`${IS_DRAFT}`.as('is_draft'), sql<boolean>`${IN_JUNK}`.as('in_junk')])
    .select(FOLDER_UID_VALIDITY.as('uid_validity'))
    .where('m.id', '=', id)
    .where('a.user_id', '=', userId)
    .executeTakeFirst();
  return row as BodyRow | undefined;
}

/**
 * The row with the images of its body, for `serveBody`. `missing`: how many of them are gone. With `sign`,
 * the raster images the table holds are served by URL and not read; any other is read, and served as without it.
 */
export async function withBodyImages(
  db: Database,
  row: BodyRow,
  sign?: InlineImageSigner,
): Promise<{ row: BodyRow; missing: number }> {
  const hashes = inlineHashesOf(row.body_html);
  if (hashes.length === 0) return { row, missing: 0 };
  try {
    const urls = new Map<string, InlineImageUrl>();
    if (sign)
      for (const [hash, { type, size }] of await describeInlineImages(db, hashes))
        if (type) urls.set(hash, { url: inlineImageUrl(hash, sign), size });
    // With a CSS @import, URLs for all the images or for none: the passes read such a body with its `data:` URIs in
    // place (`serveBody`), where they would drop a URL of ours.
    if (urls.size < hashes.length && CSS_IMPORT.test(row.body_html ?? '')) urls.clear();
    const wanted = hashes.filter((h) => !urls.has(h) && !row.inline_images?.has(h));
    const images = new Map([...(row.inline_images ?? []), ...(await loadInlineImages(db, wanted))]);
    checkInlineSize(row.body_html, (h) => (urls.get(h)?.url ?? images.get(h)?.uri ?? '').length);
    return {
      row: { ...row, inline_images: images, ...(sign ? { inline_urls: urls } : {}) },
      missing: hashes.filter((h) => !urls.has(h) && !images.has(h)).length,
    };
  } catch (err) {
    // No body we store has that much: as if its images were gone.
    if (!(err instanceof InlineImagesTooLarge)) throw err;
    return { row: { ...row, inline_images: new Map() }, missing: hashes.length };
  }
}

export type Attachment = {
  part: string;
  filename: string;
  type: string;
  size: number;
  encoding?: string;
  disposition?: string;
};

/** The stored attachment list, made safe for the contract (old rows may lack fields). */
export function attachmentsOf(value: unknown): Attachment[] {
  const list = typeof value === 'string' ? safeJson(value) : value;
  if (!Array.isArray(list)) return [];
  return list
    .filter((a): a is Record<string, unknown> => !!a && typeof a === 'object')
    .filter((a) => a.part !== undefined && a.part !== null)
    .map((a) => ({
      part: String(a.part),
      filename: typeof a.filename === 'string' ? a.filename : '',
      type: typeof a.type === 'string' && a.type ? a.type : 'application/octet-stream',
      size: typeof a.size === 'number' && a.size > 0 ? a.size : 0,
      ...(typeof a.encoding === 'string' ? { encoding: a.encoding } : {}),
      ...(typeof a.disposition === 'string' ? { disposition: a.disposition.toLowerCase() } : {}),
    }));
}

function safeJson(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}

type Address = { name: string; email: string };

function addressesOf(value: unknown): Address[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((a): a is Record<string, unknown> => !!a && typeof a === 'object' && typeof a.email === 'string')
    .map((a) => ({ name: typeof a.name === 'string' ? a.name : '', email: a.email as string }));
}

/**
 * `never`: `remoteImages` is `never` (and `blockRemoteImages` agrees, as `effectivePreferences` reads
 * the pair): nothing lets remote images through, neither the whitelist nor `?remoteImages=1`.
 * `known`: `remoteImagesKnown` is not `false`: a sender the user knows (knownSender) is let through like a
 * trusted one.
 */
export type ImagePrefs = {
  block: boolean;
  never?: boolean;
  known?: boolean;
  addresses: string[];
  domains: string[];
};

export async function imagePrefs(db: Database, userId: string): Promise<ImagePrefs> {
  const row = await db.selectFrom('users').select('preferences').where('id', '=', userId).executeTakeFirst();
  const p = (row?.preferences ?? {}) as Record<string, unknown>;
  const list = (p.imageWhitelist ?? {}) as Record<string, unknown>;
  // The previous app kept `{ domains, addresses }` as typed by the user: tolerate case, spaces, `@example.com` and
  // `.example.com`, which all mean the domain.
  const strings = (v: unknown, bare = false) =>
    Array.isArray(v)
      ? v
          .filter((x): x is string => typeof x === 'string')
          .map((x) =>
            x
              .trim()
              .toLowerCase()
              .replace(bare ? /^[@.]+/ : /^$/, ''),
          )
          .filter(Boolean)
      : [];
  return {
    block: p.blockRemoteImages !== false,
    never: p.remoteImages === 'never' && p.blockRemoteImages !== false,
    known: p.remoteImagesKnown !== false,
    addresses: strings(list.addresses),
    domains: strings(list.domains, true),
  };
}

/**
 * Remote images stay blocked unless the preference, the sender or its domain (or a parent) allows them, or
 * the sender is one the user knows (`senderKnown`, from knownSender) and `remoteImagesKnown` is on.
 */
export function imagesBlocked(
  prefs: ImagePrefs,
  sender: string | null,
  forceShow: boolean,
  senderKnown = false,
): boolean {
  if (prefs.never) return true;
  if (forceShow || !prefs.block) return false;
  if (senderKnown && prefs.known !== false) return false;
  const from = (sender ?? '').toLowerCase();
  if (from && prefs.addresses.includes(from)) return false;
  const domain = from.split('@')[1] ?? '';
  const labels = domain.split('.');
  for (let i = 0; i < labels.length - 1; i++) {
    if (prefs.domains.includes(labels.slice(i).join('.'))) return false;
  }
  return true;
}

/**
 * A sender the user knows: one of their contacts (a card of theirs, or someone they wrote to; not one only
 * collected from received mail, `is_auto`), or one of their own addresses. The From address is what is
 * compared, as the trusted senders list does.
 */
export async function knownSender(db: Database, userId: string, email: string | null): Promise<boolean> {
  const e = (email ?? '').trim().toLowerCase();
  if (!e.includes('@')) return false;
  const { rows } = await sql<{ known: boolean }>`
    SELECT (
      EXISTS (
        SELECT 1 FROM contacts c
         WHERE c.user_id = ${userId} AND (c.is_auto = false OR c.send_count > 0)
           AND (lower(c.primary_email) = ${e}
                OR EXISTS (
                  SELECT 1
                    FROM jsonb_array_elements(
                           CASE WHEN jsonb_typeof(c.emails) = 'array' THEN c.emails ELSE '[]'::jsonb END) x
                   WHERE lower(x->>'value') = ${e}))
      )
      OR EXISTS (SELECT 1 FROM email_accounts a WHERE a.user_id = ${userId} AND lower(a.email_address) = ${e})
      OR EXISTS (
        SELECT 1 FROM account_aliases al JOIN email_accounts a ON a.id = al.account_id
         WHERE a.user_id = ${userId} AND lower(al.email) = ${e}
      )
    ) AS known`.execute(db);
  return rows[0]?.known === true;
}

/**
 * The image preferences of one body: `senderKnown` is looked up only when it can change the answer (images
 * blocked by the preference, `remoteImagesKnown` on, the sender not already trusted). A draft is the user's own, but
 * the pictures it quotes are of the mail it answers: its From says nothing about them. In Junk no From is
 * believed, the trusted senders' neither. When the server reports a failure of the sender, a known one is not
 * recognized; a sender the user listed as trusted still is, and one the server says nothing of too.
 */
export async function bodyImagePrefs(
  db: Database,
  userId: string,
  row: Pick<BodyRow, 'from_email' | 'is_draft' | 'in_junk' | 'sender_verified' | 'sender_failed'>,
  forceShow: boolean,
): Promise<{ prefs: ImagePrefs; senderKnown: boolean }> {
  const stored = await imagePrefs(db, userId);
  const prefs = row.in_junk ? { ...stored, known: false, addresses: [], domains: [] } : stored;
  const failed = senderState(row.sender_verified, row.sender_failed) === 'failed';
  const asks =
    !row.is_draft && !failed && prefs.known !== false && imagesBlocked(prefs, row.from_email, forceShow);
  return { prefs, senderKnown: asks && !prefs.never ? await knownSender(db, userId, row.from_email) : false };
}

/**
 * `sign`: the user's signer of proxy references (imageSigner). `senderKnown`: the sender is one the user
 * knows (bodyImagePrefs).
 */
export type BodyOptions = {
  remoteImages: boolean;
  original: boolean;
  sign: ImageSigner;
  senderKnown?: boolean;
};

export const BODY_REPAIR_TIMEOUT_MS = 8_000;
export const REPAIR_RETRY_MS = 10 * 60_000;
/** Inline images larger than this are left as they are (no data: URI). */
export const MAX_INLINE_IMAGE_BYTES = 10 * 1024 * 1024;
/** All the inline images of one body together. */
export const MAX_INLINE_TOTAL_BYTES = 30 * 1024 * 1024;

// One place for each run of white space, and no `<` inside a tag (stored bodies escape it): linear on any body.
const HTTP_IMAGE = /<img\b[^<>]*\bsrc\s*=\s*(?:["']\s*)?http:\/\//i;

/** A stored body worth fetching again: unresolved cid: images, http images from before, image parts. */
export function needsRepair(row: BodyRow): boolean {
  if (row.is_draft || row.body_html === null) return false;
  return (
    needsCidRefetch(row.body_html) ||
    HTTP_IMAGE.test(row.body_html) ||
    needsImageRefetch(row.body_html, attachmentsOf(row.attachments))
  );
}

/**
 * A body was fetched and stored, as the engine's body service counts it (`isStoredBody`). Not the attachment
 * list alone: the old backend's sync wrote one before any body was fetched, and counting it hid the text of
 * every such message behind its files. A body of attachments only is stored with an empty text instead.
 */
export const hasStoredBody = (row: BodyRow) => isStoredBody({ html: row.body_html, text: row.body_text });

const CID_REF = /(["'(]\s*)cid:([^"'()\s>]+)/gi;

const normCid = (cid: string) => {
  let out = cid.trim().replace(/^<|>$/g, '');
  try {
    out = decodeURIComponent(out);
  } catch {
    // kept as written
  }
  return out.toLowerCase();
};

/** The Content-IDs an HTML body references, normalized. */
export function referencedCids(html: string): Set<string> {
  const out = new Set<string>();
  for (const m of html.matchAll(CID_REF)) out.add(normCid(m[2] ?? ''));
  return out;
}

/**
 * Replaces the cid: references of `html` by data: URIs of the parts they name. Only raster images
 * recognized by their bytes are embedded. `complete` says every reference was settled: embedded, or
 * named no part of the message (nothing to wait for). `parts` are the part ids embedded.
 */
export async function inlineCids(
  ops: MailOps,
  ref: MessageRef,
  html: string,
  attachments: Array<{ partId: string; contentType: string; contentId?: string | null }>,
): Promise<{ html: string; complete: boolean; parts: Set<string> }> {
  const wanted = referencedCids(html);
  const parts = new Set<string>();
  if (wanted.size === 0) return { html, complete: true, parts };
  let byCid: Map<string, { partId: string }>;
  try {
    byCid = await ops.contentIds(ref, attachments);
  } catch {
    return { html, complete: false, parts };
  }
  const uris = new Map<string, string>();
  let complete = true;
  let budget = MAX_INLINE_TOTAL_BYTES;
  for (const cid of wanted) {
    const part = byCid.get(cid);
    if (!part) continue;
    let fetched: Awaited<ReturnType<MailOps['fetchPart']>>;
    try {
      fetched = await ops.fetchPart(ref, part.partId);
    } catch {
      complete = false;
      continue;
    }
    if (!fetched) {
      complete = false;
      continue;
    }
    const size = fetched.content.byteLength;
    const type = sniffImageType(fetched.content);
    if (!type || type === 'image/x-icon' || size > MAX_INLINE_IMAGE_BYTES || size > budget) continue;
    budget -= size;
    uris.set(cid, `data:${type};base64,${Buffer.from(fetched.content).toString('base64')}`);
    parts.add(part.partId);
  }
  const out = html.replace(CID_REF, (all, before: string, cid: string) => {
    const uri = uris.get(normCid(cid));
    return uri ? `${before}${uri}` : all;
  });
  return { html: out, complete, parts };
}

/**
 * The body stored while the engine fetched, if any: the real engine stores what it fetches, with a
 * fuller attachment list (encoding, disposition) than MailEngine hands back. Serving it, rather than
 * storing over it, makes the first open show what every later one will (render differential, #25).
 */
async function storedSince(
  db: Database,
  row: BodyRow,
): Promise<Pick<BodyRow, 'body_html' | 'body_text' | 'attachments' | 'snippet'> | null> {
  const now = await db
    .selectFrom('messages')
    .select(['body_html', 'body_text', 'attachments', 'snippet', 'uid', 'folder'])
    .where('id', '=', row.id)
    .executeTakeFirst()
    .catch(() => undefined);
  if (!now || String(now.uid) !== String(row.uid) || now.folder !== row.folder) return null;
  const list = attachmentsOf(now.attachments);
  if (now.body_html === null && now.body_text === null && list.length === 0) return null;
  const changed =
    now.body_html !== row.body_html ||
    now.body_text !== row.body_text ||
    JSON.stringify(list) !== JSON.stringify(attachmentsOf(row.attachments));
  return changed
    ? {
        body_html: now.body_html,
        body_text: now.body_text,
        attachments: now.attachments,
        snippet: now.snippet,
      }
    : null;
}

/**
 * Whether the engine marked this message as encrypted while it fetched the body (it stores the marker as
 * the snippet; MailEngine.fetchBody does not return it). Same row, same place as the message we fetched.
 */
async function engineMarked(db: Database, row: BodyRow): Promise<boolean> {
  const now = await db
    .selectFrom('messages')
    .select(['snippet', 'uid', 'folder'])
    .where('id', '=', row.id)
    .executeTakeFirst()
    .catch(() => undefined);
  return (
    !!now &&
    String(now.uid) === String(row.uid) &&
    now.folder === row.folder &&
    now.snippet === PGP_ENCRYPTED_SNIPPET
  );
}

/**
 * Fetches the body from the engine, embeds its inline images, sanitizes and stores it (only over the
 * row as read, so a newer body or a reused UID is never overwritten). Throws engine errors. `background`: a
 * hover prefetch (`prefetch=1`), which the engine runs at low priority without counting it as user activity.
 * `lostImages`: the fetch is for images the stored body names and the database no longer has.
 */
export async function fetchBodyInto(
  db: Database,
  ops: MailOps,
  row: BodyRow,
  timeoutMs: number,
  { lostImages = false, ...opts }: { background?: boolean; lostImages?: boolean } = {},
): Promise<BodyRow> {
  const ref = refOf(row);
  const fetched = await withTimeout(ops.fetchBody(ref, opts), timeoutMs);
  let html: string | null = null;
  let complete = true;
  let inlined = new Set<string>();
  if (fetched.html) {
    const inline = await inlineCids(ops, ref, fetched.html, fetched.attachments);
    complete = inline.complete;
    inlined = inline.parts;
    html = sanitizeEmail(inline.html, { onWarning: () => {} });
  }
  const attachments = fetched.attachments
    .filter((a) => !inlined.has(a.partId))
    .map((a) => ({
      part: a.partId,
      filename: a.filename ?? '',
      type: a.contentType,
      size: a.size,
    }));
  const text = fetched.text;
  const over = { html: row.body_html, text: row.body_text, uid: row.uid, folder: row.folder };
  if (!html && !text && attachments.length === 0) {
    // An empty answer never replaces a stored body; a repair that found nothing settles it.
    if (row.body_html !== null) {
      const kept = await keepBodySettled(db, row.id, over).catch(() => null);
      return kept ? { ...row, body_html: kept } : row;
    }
    const snippet = (await engineMarked(db, row)) ? PGP_ENCRYPTED_SNIPPET : row.snippet;
    return { ...row, body_html: null, body_text: null, attachments: [], snippet };
  }
  const stored = await storedSince(db, row);
  if (stored) return { ...row, ...stored };
  if (lostImages) {
    // The engine stored the same body again, images included: the row looks unchanged and is whole.
    const { row: whole, missing } = await withBodyImages(db, row);
    if (missing === 0) return whole;
  }
  // An encrypted message lists as the marker, and the marker is how its row remembers it (see pgpOf).
  const snippet = (await engineMarked(db, row))
    ? PGP_ENCRYPTED_SNIPPET
    : (text ?? '').replace(/\s+/g, ' ').trim().slice(0, 200);
  const body = bodyToStore(html, complete);
  await storeBody(db, row.id, { ...body, text, attachments, snippet }, { over }).catch(() => false);
  return {
    ...row,
    body_html: body.html,
    body_text: text,
    attachments,
    snippet,
    inline_images: new Map(body.images.map((i) => [i.hash, i])),
  };
}

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/**
 * The proxy URL of a reference as written, with its signature. Encoded beyond encodeURIComponent (which
 * keeps ! ' ( ) *) so it is safe in an attribute, an inline style or a <style> block.
 */
export function imageProxyPath(
  messageId: string,
  raw: string,
  width: number | null,
  sign: ImageSigner,
): string {
  // A lone surrogate would make encodeURIComponent throw (and the body answer 500): it becomes
  // U+FFFD, so that reference matches nothing and its image is simply not served.
  const wellFormed = raw.replace(LONE_SURROGATE, '\uFFFD');
  const u = encodeURIComponent(wellFormed).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  const w = width !== null && Number.isInteger(width) && width >= 1 && width <= 4000 ? `&w=${width}` : '';
  return `/api/mail/messages/${messageId}/image?u=${u}${w}&s=${sign(messageId, wellFormed)}`;
}

/**
 * The `pgp` of a body: `"encrypted"`, `"signed"` or null. The server only recognizes OpenPGP mail
 * (no keys); the browser decrypts or verifies from the raw message. Nothing but the snippet is stored for
 * it: an encrypted message is recognized by its snippet marker (written at sync and at body fetch), a
 * signed one by its text (inline) and its `application/pgp-signature` attachment (PGP/MIME).
 */
export function pgpOf(
  row: Pick<BodyRow, 'snippet' | 'body_html' | 'body_text' | 'attachments'>,
): 'encrypted' | 'signed' | null {
  if (row.snippet === PGP_ENCRYPTED_SNIPPET) return 'encrypted';
  return pgpBodyKind({
    pgp: detectInlinePgp(row.body_text),
    html: row.body_html,
    attachments: attachmentsOf(row.attachments).map((a) => ({ contentType: a.type })),
  });
}

// A CSS @import, escaped or not, ends at the next `;`, which may be the one of a `data:` URI.
const CSS_IMPORT = /@import|@[\w-]*\\/i;

/**
 * The served body: dark CSS split out, remote images blocked or proxied for this response only. The row comes
 * from `withBodyImages`: an image it does not hold shows as a broken one, never as our reference.
 */
export function serveBody(row: BodyRow, prefs: ImagePrefs, opts: BodyOptions) {
  const blocked = imagesBlocked(prefs, row.from_email, opts.remoteImages, opts.senderKnown === true);
  let html: string | null = null;
  let darkCss: string | null = null;
  let lightOnly = false;
  let hasBlocked = false;
  let pixels = 0;
  let links = 0;
  const uris = new Map<string, { uri: string }>(row.inline_images ?? []);
  for (const [hash, { url }] of row.inline_urls ?? []) uris.set(hash, { uri: url });
  // The passes run on the body without its images, put back at the end: they read a reference as they read a
  // `data:` URI, and megabytes of base64 are not scanned a dozen times. One exception: CSS_IMPORT. Never both, and only
  // the references stored as ours are filled in: the passes join pieces of the sender's text (`holdInlineImages`).
  // Not with URLs, which hold no `;` and which the passes would drop as local ones.
  const settled = withoutCidMarker(row.body_html);
  const late = isCompactBody(settled) && (!!row.inline_urls?.size || !CSS_IMPORT.test(settled));
  const body = late ? holdInlineImages(settled) : null;
  const stored = body ? body.html : settled && expandInlineImages(settled, uris, MISSING_IMAGE).html;
  if (stored) {
    // Local references go first (a body stored before the sanitizer dropped them), then remote images
    // are blocked or proxied, on the whole body: its dark-scheme CSS gets the same treatment. Links
    // lose their click-tracking parameters, which touches no image.
    const linkStats: { links?: number } = {};
    const local = stripTrackingLinks(dropLocalImageRefs(stored, body?.held), linkStats);
    links = linkStats.links ?? 0;
    let shown: string;
    if (blocked) {
      // Tracking images are blocked with the rest: counted on the body before blocking.
      pixels = trackerImageCount(local);
      shown = blockRemoteImages(local);
    } else {
      const stats: { trackers?: number } = {};
      shown = proxyRemoteImages(local, (raw, width) => imageProxyPath(row.id, raw, width, opts.sign), stats);
      pixels = stats.trackers ?? 0;
    }
    const parts = splitDarkScheme(shown);
    html = parts.html;
    darkCss = parts.darkCss;
    lightOnly = parts.lightOnly || (!darkCss && html !== null && paintsItsOwnColors(html));
    // What drives the "load images" button: a change to the HTML itself, as before.
    hasBlocked = blocked && html !== splitDarkScheme(local).html;
    if (body) {
      html = html && fillInlineImages(html, body.held, uris, MISSING_IMAGE);
      darkCss = darkCss && fillInlineImages(darkCss, body.held, uris, MISSING_IMAGE);
    }
  }
  const sender = row.sender_email && row.sender_email.toLowerCase() !== (row.from_email ?? '').toLowerCase();
  return {
    html,
    darkCss,
    lightOnly,
    inlineImagesFitted: false,
    // '' marks a body of attachments only as fetched (storeBody); there is no text to show.
    text: row.body_text || null,
    attachments: attachmentsOf(row.attachments),
    pgp: pgpOf(row),
    hasBlockedRemoteImages: hasBlocked,
    remoteImagesBlocked: blocked,
    remoteImagesProxied: !blocked,
    trackersBlocked: pixels + links,
    trackersBlockedByKind: { pixels, links },
    senderVerified: row.sender_verified ?? null,
    senderFailed: row.sender_failed ?? null,
    // A list changes the mails it passes on, and their signature then fails: nothing is said of those.
    senderWarning: senderState(row.sender_verified, row.sender_failed) === 'failed' && row.is_bulk !== true,
    senderEmail: sender ? row.sender_email : null,
    senderName: sender ? row.sender_name : null,
    forwardedFromEmail: row.forwarded_from_email,
    forwardedFromName: row.forwarded_from_name,
    forwardedVia: row.forwarded_via,
    bccAddresses: addressesOf(row.bcc_addresses),
  };
}

const formatList = (v: unknown) =>
  addressesOf(v)
    .map((a) => (a.name ? `"${a.name.replace(/["\\]/g, '')}" <${a.email}>` : a.email))
    .join(', ');

const strictUtf8 = new TextDecoder('utf-8', { fatal: true });
const win1252 = new TextDecoder('windows-1252');

/**
 * The header block as text, line by line: UTF-8 when the line is valid UTF-8, else Windows-1252 (the
 * policy of `@plimail/mime`'s header reader), so a raw 8-bit Latin-1 line never turns into U+FFFD.
 */
export function headerText(block: Uint8Array): string {
  const lines: string[] = [];
  let start = 0;
  for (let i = 0; i <= block.length; i++) {
    if (i !== block.length && block[i] !== 0x0a) continue;
    const line = block.subarray(start, i);
    try {
      lines.push(strictUtf8.decode(line));
    } catch {
      lines.push(win1252.decode(line));
    }
    start = i + 1;
  }
  return lines.join('\n');
}

/** Headers rebuilt from the stored row, when the server gave none. */
export function headersFromRow(row: BodyRow): string {
  const lines: string[] = [];
  const add = (name: string, value: string | null | undefined) => {
    if (value) lines.push(`${name}: ${value.replace(/[\r\n]+/g, ' ')}`);
  };
  add(
    'From',
    row.from_name ? `"${row.from_name.replace(/["\\]/g, '')}" <${row.from_email ?? ''}>` : row.from_email,
  );
  add('To', formatList(row.to_addresses));
  add('Cc', formatList(row.cc_addresses));
  add('Reply-To', formatList(row.reply_to));
  add('Subject', row.subject);
  add('Date', row.date ? new Date(row.date).toUTCString() : null);
  add('Message-ID', row.message_id ? `<${row.message_id.replace(/^<|>$/g, '')}>` : null);
  add('In-Reply-To', row.in_reply_to);
  add('References', row.thread_references);
  return lines.join('\r\n');
}

/**
 * The Bcc addresses of a raw header block: every Bcc line, encoded words decoded, addresses lowercased,
 * entries without an address (`undisclosed-recipients:;`) left out.
 */
export function bccFromHeaders(headers: string): Address[] {
  return parseHeadersOnly(new TextEncoder().encode(headers)).bcc.map((a) => ({
    name: a.name,
    email: a.email.toLowerCase(),
  }));
}

/** The decoded Subject of a raw header block, or ''. */
export function subjectFromHeaders(headers: string): string {
  return parseHeadersOnly(new TextEncoder().encode(headers)).subject.trim();
}

/** The `Message-ID` header of a raw header block, or null. */
export function messageIdFromHeaders(headers: string): string | null {
  const unfolded = headers.replace(/\r?\n[ \t]+/g, ' ');
  const line = unfolded.split(/\r?\n/).find((l) => /^message-id:/i.test(l));
  return line ? line.slice(line.indexOf(':') + 1).trim() || null : null;
}

/** Message-IDs compared without angle brackets, whitespace or case. */
export const sameMessageId = (a: string | null, b: string | null) =>
  (a ?? '').replace(/[<>\s]/g, '').toLowerCase() === (b ?? '').replace(/[<>\s]/g, '').toLowerCase();

// ── Downloads ─────────────────────────────────────────────────────────────────

/**
 * At most `max` UTF-16 units, never half of a surrogate pair: a lone surrogate makes `encodeURIComponent`
 * throw, and the download would fail with a 500.
 */
export function truncateName(name: string, max: number): string {
  if (name.length <= max) return name;
  const last = name.charCodeAt(max - 1);
  return name.slice(0, last >= 0xd800 && last <= 0xdbff ? max - 1 : max);
}

/** Device names Windows refuses as a file name, with or without an extension (`CON.txt`). */
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

/**
 * A file name safe to show and to put in a ZIP: no path separator, colon, control character or bidi control
 * (which could fake the extension), not `.` or `..`, no Windows device name (`CON.txt` becomes `CON_.txt`),
 * Unicode kept, at most 255 units.
 */
export function safeFilename(name: string): string {
  const cleaned = name
    // Lone surrogates (a name already cut in half elsewhere) become U+FFFD, as String#toWellFormed does.
    .replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '\ufffd')
    .replace(/[/\\:]/g, '_')
    // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what it removes
    .replace(/[\x00-\x1f\x7f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')
    .trim();
  const out = truncateName(cleaned, 255).trim();
  if (!out || /^\.+$/.test(out)) return 'attachment';
  const dot = out.indexOf('.');
  const stem = dot < 0 ? out : out.slice(0, dot);
  return WINDOWS_RESERVED.test(stem.trimEnd()) ? `${stem}_${out.slice(stem.length)}` : out;
}

// Types a browser would run or apply from a same-origin URL: markup that can hold script once
// opened, and script and style that a `<script src>` or `<link>` would load (with nosniff, only the
// declared type decides). A sender picks the type, so these are served as opaque bytes.
const ACTIVE_TYPE =
  /^(?:text\/(?:html|xml|xsl|css|javascript|ecmascript|jscript|livescript|x-javascript|x-ecmascript|vbscript)|application\/(?:[\w.+-]*\+xml|xml|xhtml\+xml|javascript|ecmascript|x-javascript|x-ecmascript|json\+javascript)|image\/svg\+xml|[\w.+-]+\/[\w.+-]*script)$/i;

/** The type an attachment is served under: the sender's, unless it is active (see ACTIVE_TYPE). */
export function servedAttachmentType(declared: string | null | undefined): string {
  const type = (declared ?? '').split(';', 1)[0]?.trim() ?? '';
  if (!/^[\w.+-]+\/[\w.+-]+$/.test(type) || ACTIVE_TYPE.test(type)) return 'application/octet-stream';
  return declared?.trim() ?? type;
}

/**
 * The type a downloaded file is sent under, for this caller. The contract names `application/octet-stream`, and a
 * client generated from it (the iPhone app up to 0.1.31) asks for that type by name and refuses any other: it gets
 * it. Whoever takes any type (a browser) gets the file's own.
 */
export function downloadType(declared: string | null | undefined, accept: string | undefined): string {
  const type = servedAttachmentType(declared);
  const own = type.split(';', 1)[0]?.trim().toLowerCase() ?? '';
  const asked = (accept ?? '').split(',').map((a) => a.split(';', 1)[0]?.trim().toLowerCase());
  if (!asked.includes('application/octet-stream')) return type;
  const takesOwn = ['*/*', own, `${own.split('/', 1)[0]}/*`].some((a) => asked.includes(a));
  return takesOwn ? type : 'application/octet-stream';
}

/**
 * Headers for a file from a message served under Plimail's origin: never rendered inline, never
 * sniffed, and sandboxed with nothing allowed if a browser shows it anyway.
 */
export const attachmentSafetyHeaders = {
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "sandbox; default-src 'none'; base-uri 'none'",
  'Cross-Origin-Resource-Policy': 'same-origin',
} as const;

/**
 * `attachment; filename="<ascii>"; filename*=UTF-8''<RFC 5987 encoded>`, with a cleaned name; `inline; ...`
 * for a previewable attachment (see previewType).
 */
export function contentDisposition(
  name: string,
  disposition: 'attachment' | 'inline' = 'attachment',
): string {
  const cleaned = safeFilename(name);
  const ascii = cleaned.replace(/[^\x20-\x7e]|["\\]/g, '_');
  const encoded = encodeURIComponent(cleaned).replace(
    /['()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `${disposition}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

// ── Inline preview (`mail.getAttachment?inline=1`) ──
//
// Served inline under Plimail's origin, a file is a document of that origin: only types that can hold no
// script are allowed. The PDF viewer iframe cannot carry `sandbox` (Chromium then shows an error page instead
// of the PDF), so SVG, HTML, XML and text are never on the list, whatever the sender declares.

const ascii = (s: string) => Array.from(s, (ch) => ch.charCodeAt(0));
const startsWith = (b: Uint8Array, sig: number[], at = 0) =>
  b.byteLength >= at + sig.length && sig.every((x, i) => b[at + i] === x);
const text = (b: Uint8Array, from: number, to: number) => String.fromCharCode(...b.subarray(from, to));

/** The first bytes a preview check reads: AVIF lists its brands across the whole `ftyp` box, up to this cap. */
export const PREVIEW_HEAD_BYTES = 4096;

/** An ISO BMFF `ftyp` box (first box of the file) whose major or a compatible brand is AVIF. */
function isAvif(b: Uint8Array): boolean {
  if (b.byteLength < 16 || text(b, 4, 8) !== 'ftyp') return false;
  const size = ((b[0] ?? 0) << 24) | ((b[1] ?? 0) << 16) | ((b[2] ?? 0) << 8) | (b[3] ?? 0);
  const end = Math.min(size >>> 0, b.byteLength, PREVIEW_HEAD_BYTES);
  if (end < 16) return false;
  const brands = [text(b, 8, 12)];
  for (let i = 16; i + 4 <= end; i += 4) brands.push(text(b, i, i + 4));
  return brands.some((brand) => brand === 'avif' || brand === 'avis');
}

/** The previewable types, each with the check of its first bytes. */
const PREVIEWABLE: Record<string, (b: Uint8Array) => boolean> = {
  'application/pdf': (b) => startsWith(b, ascii('%PDF-')),
  'image/png': (b) => startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  'image/jpeg': (b) => startsWith(b, [0xff, 0xd8, 0xff]),
  'image/gif': (b) => startsWith(b, ascii('GIF87a')) || startsWith(b, ascii('GIF89a')),
  'image/webp': (b) => startsWith(b, ascii('RIFF')) && startsWith(b, ascii('WEBP'), 8),
  'image/avif': isAvif,
};

/** Names some mailers put on a JPEG. */
const ALIASES: Record<string, string> = { 'image/jpg': 'image/jpeg', 'image/pjpeg': 'image/jpeg' };

/**
 * The type an attachment is previewed under, from the type it is declared with in the body's list: one of
 * PREVIEWABLE (parameters dropped, aliases folded), or null when it cannot be previewed.
 */
export function previewType(declared: string | null | undefined): string | null {
  const type = (declared ?? '').split(';', 1)[0]?.trim().toLowerCase() ?? '';
  const canonical = ALIASES[type] ?? type;
  return Object.hasOwn(PREVIEWABLE, canonical) ? canonical : null;
}

/** The bytes really are of `type` (one of PREVIEWABLE): a sender's declared type is not trusted alone. */
export function bytesMatchPreviewType(type: string, bytes: Uint8Array): boolean {
  const check = Object.hasOwn(PREVIEWABLE, type) ? PREVIEWABLE[type] : undefined;
  return check ? check(bytes) : false;
}

/**
 * CSP of a previewed file opened as a document: the browser's image document with its own inline style and
 * nothing else, an opaque origin (`sandbox`), framed only by Plimail. Chromium's PDF viewer renders under it
 * (checked in Chromium 159, top level and in an iframe without a `sandbox` attribute); what it refuses is the
 * iframe's `sandbox` attribute, not this header.
 */
export const PREVIEW_CSP =
  "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; base-uri 'none'; sandbox; frame-ancestors 'self'";

/** Distinct names in one ZIP: `a.pdf`, `a (2).pdf`, `a (3).pdf`. */
export function uniqueNames(names: string[]): string[] {
  const seen = new Set<string>();
  return names.map((raw) => {
    const name = raw || 'attachment';
    if (!seen.has(name.toLowerCase())) {
      seen.add(name.toLowerCase());
      return name;
    }
    const dot = name.lastIndexOf('.');
    const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
    for (let i = 2; ; i++) {
      const candidate = `${stem} (${i})${ext}`;
      if (!seen.has(candidate.toLowerCase())) {
        seen.add(candidate.toLowerCase());
        return candidate;
      }
    }
  });
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (const byte of data) c = (CRC_TABLE[(c ^ byte) & 0xff] as number) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** A ZIP archive (deflate level 6, UTF-8 names), built in memory: the input is capped at 150 MB. */
export function buildZip(files: Array<{ name: string; content: Uint8Array }>): Uint8Array {
  const chunks: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const file of files) {
    const name = Buffer.from(file.name, 'utf8');
    const data = deflateRawSync(file.content, { level: 6 });
    const crc = crc32(file.content);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(file.content.length, 22);
    local.writeUInt16LE(name.length, 26);
    chunks.push(local, name, data);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(0x0800, 8);
    entry.writeUInt16LE(8, 10);
    entry.writeUInt32LE(crc, 16);
    entry.writeUInt32LE(data.length, 20);
    entry.writeUInt32LE(file.content.length, 24);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt32LE(offset, 42);
    central.push(entry, name);
    offset += local.length + name.length + data.length;
  }
  const centralSize = central.reduce((n, b) => n + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...chunks, ...central, end]));
}
