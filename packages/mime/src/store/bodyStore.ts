// Body storage rules (behaviour of the old messageBodyStore.js / cidRefs.js; the old and new backend share rows):
// - Table `messages`, columns body_html, body_text (text), attachments (jsonb array), snippet. NOT encrypted: no
//   encryptBytes/AAD involved, plain columns. No size limit or eviction here; a body stays until replaced.
// - body_html holds already-sanitized HTML (the caller sanitizes). When the fetch was complete (every inline image read)
//   it ends with CIDS_SETTLED so the body is not fetched again for unresolved cid: references.
// - The images of body_html are kept apart, each once: the column holds references (./inlineImages.ts). `StoredBody`
//   and `BodyGuard` carry the column as it is; who shows a body puts the images back (`withInlineImages`). A guard
//   made of the shown HTML would never match its row.
// - NUL bytes are stripped from text and snippet (PostgreSQL text rejects 0x00). In HTML they become U+FFFD instead:
//   the sanitizer already removed them, and deleting characters from sanitized HTML could join a `</sty` and a `le>`
//   into a tag it never saw. HTML with nothing left is stored as NULL.
// - Nothing is written when the fetch gave no html, text or attachments: a transient empty fetch must not overwrite a
//   good cached body. The snippet is replaced only by a non-empty one.
// - A body is stored when body_html or body_text is not NULL (`isStoredBody`); an attachment list alone proves
//   nothing, because the old backend's sync wrote one from BODYSTRUCTURE before any body was fetched. A fetch that
//   found only attachments (S/MIME, PGP/MIME, a lone file) stores body_text '' so it is not fetched on every open.
// - `over` (the row as read before the fetch) makes the write conditional: it lands only while the row still holds that
//   body at that uid and folder, so a late repair cannot clobber a body stored since or a reused UID (#640).
// - Stale = cached but worth fetching again: cid: references without the current marker (needsCidRefetch), or an image
//   attachment and no current marker (needsImageRefetch). A body under an older marker is `settledEarlier`. Bumping the
//   marker version invalidates every body fetched before it. Served HTML never carries the marker. The marker counts
//   only as the very end of the body, where settleCids writes it, so taking it off never joins two pieces of HTML.
import type { Database } from '@plimail/core';
import { sql } from 'kysely';
import { compactHtml, type InlineImage, isCompactBody, savingImages } from './inlineImages.ts';

// 4: an image sent as an attachment but referenced by its Content-ID is shown (feedback 83). Only a body that
// still has a cid: reference is fetched again for it: under 3, one with an image attachment and no cid: left
// has nothing more to gain, so it stays settled (IMAGES_SETTLED).
export const CIDS_SETTLED = '<!--mf-cids-settled:4-->';
const LEGACY_CIDS_SETTLED = [
  '<!--mf-cids-settled:3-->',
  '<!--mf-cids-settled:2-->',
  '<!--mf-cids-settled-->',
];
const IMAGES_SETTLED = [CIDS_SETTLED, '<!--mf-cids-settled:3-->'];
const CID_REFERENCE = /["'(]\s*cid:/i;
const RASTER_IMAGE_NAME = /\.(png|gif|jpe?g|jpe|jfif|webp|bmp|avif|heic|heif|tiff?)$/i;

/** A fetched body, ready to store. `html` is already sanitized. */
export interface StoredBodyInput {
  html?: string | null;
  text?: string | null;
  attachments?: StoredAttachment[] | null;
  /** Preview line; stored only when non-empty. */
  snippet?: string | null;
  /** The fetch read every inline image: mark the HTML as settled. */
  cidsComplete?: boolean;
  /** `html` comes from `bodyToStore`, with these images: it is stored as it is. */
  images?: InlineImage[];
}

export interface StoredAttachment {
  type?: string;
  filename?: string;
  [key: string]: unknown;
}

export interface StoredBody {
  /** HTML as stored: markers included, images as references. */
  html: string | null;
  text: string | null;
  attachments: StoredAttachment[];
  snippet: string | null;
}

/** The row a repair read before fetching, as stored; the write lands only while the row still holds this. */
export interface BodyGuard {
  html: string | null;
  text: string | null;
  uid: number | string | bigint;
  folder: string;
}

export const stripNul = <T>(value: T): T =>
  typeof value === 'string' ? (value.replace(/\0/g, '') as T) : value;

const ALL_CIDS_SETTLED = [CIDS_SETTLED, ...LEGACY_CIDS_SETTLED];

// Replacement, not deletion: see the NUL rule above.
const nulInHtml = (html: string): string => html.replace(/\0/g, '\uFFFD');

export const withoutCidMarker = (html: string | null): string | null => {
  if (html === null) return null;
  const marker = ALL_CIDS_SETTLED.find((m) => html.endsWith(m));
  return marker ? html.slice(0, -marker.length) : html;
};

export const hasCidReference = (html: string | null | undefined): boolean =>
  !!html && CID_REFERENCE.test(html);

export const needsCidRefetch = (html: string | null | undefined): boolean =>
  hasCidReference(html) && !(html as string).endsWith(CIDS_SETTLED);

export const settledEarlier = (html: string | null | undefined): boolean =>
  !!html && LEGACY_CIDS_SETTLED.some((m) => html.endsWith(m));

export const needsImageRefetch = (
  html: string | null | undefined,
  attachments: StoredAttachment[],
): boolean =>
  !!html &&
  !IMAGES_SETTLED.some((m) => html.endsWith(m)) &&
  attachments.some(
    (a) =>
      /^image\//i.test(String(a?.type ?? '')) || RASTER_IMAGE_NAME.test(String(a?.filename ?? '').trim()),
  );

/** Marks `html` settled when the fetch was complete. */
export function settleCids(html: string | null, complete: boolean | undefined): string | null {
  if (!complete || !html || html.endsWith(CIDS_SETTLED)) return html;
  return `${withoutCidMarker(html)}${CIDS_SETTLED}`;
}

/** The HTML storeBody keeps, its images still in it: NUL replaced, marked settled when complete, NULL when blank. */
export function htmlToStore(html: string | null | undefined, complete: boolean | undefined): string | null {
  const cleaned = html ? nulInHtml(html) : null;
  return cleaned?.trim() ? settleCids(cleaned, complete) : null;
}

/** `body_html` for a fetched body, and the images it names. */
export function bodyToStore(
  html: string | null | undefined,
  complete: boolean | undefined,
): { html: string | null; images: InlineImage[] } {
  const whole = htmlToStore(html, complete);
  return whole === null ? { html: null, images: [] } : compactHtml(whole);
}

function parseAttachments(value: unknown): StoredAttachment[] {
  const parsed = typeof value === 'string' ? JSON.parse(value || '[]') : value;
  return Array.isArray(parsed) ? parsed : [];
}

export async function getStoredBody(db: Database, messageId: string): Promise<StoredBody | null> {
  const row = await db
    .selectFrom('messages')
    .select(['body_html', 'body_text', 'attachments', 'snippet'])
    .where('id', '=', messageId)
    .executeTakeFirst();
  if (!row) return null;
  return {
    html: row.body_html,
    text: row.body_text,
    attachments: parseAttachments(row.attachments),
    snippet: row.snippet,
  };
}

/** Whether the row holds a fetched body (see the rule above): an attachment list alone does not count. */
export const isStoredBody = (body: { html: string | null; text: string | null }): boolean =>
  body.html !== null || body.text !== null;

/** Stores a fetched body. Returns whether a row was written. */
export async function storeBody(
  db: Database,
  messageId: string,
  body: StoredBodyInput,
  opts: { over?: BodyGuard } = {},
): Promise<boolean> {
  const { html, images } = body.images
    ? { html: body.html ?? null, images: body.images }
    : bodyToStore(body.html, body.cidsComplete);
  const attachments = body.attachments ?? [];
  const text = stripNul(body.text ?? (html ? null : ''));
  const snippet = stripNul(body.snippet ?? '');
  if (!html && !body.text && attachments.length === 0) return false;

  return savingImages(db, images, async (trx) => {
    let query = trx
      .updateTable('messages')
      .set({
        body_html: html,
        body_text: text,
        attachments: JSON.stringify(attachments),
        snippet: sql<string | null>`CASE WHEN ${snippet} != '' THEN ${snippet} ELSE snippet END`,
      })
      .where('id', '=', messageId);
    if (opts.over) {
      const o = opts.over;
      query = query
        .where(sql<boolean>`body_html IS NOT DISTINCT FROM ${o.html}`)
        .where(sql<boolean>`body_text IS NOT DISTINCT FROM ${o.text}`)
        .where('uid', '=', String(o.uid))
        .where('folder', '=', o.folder);
    }
    const result = await query.executeTakeFirst();
    return Number(result.numUpdatedRows) > 0;
  });
}

/**
 * Marks an existing HTML body settled (a repair fetch that returned no HTML). Same guard rule as storeBody.
 * Returns the body as stored.
 */
export async function keepBodySettled(
  db: Database,
  messageId: string,
  over: BodyGuard,
): Promise<string | null> {
  const settled = settleCids(over.html, true);
  // A body stored before its images were kept apart is whole: they are taken out now.
  const { html: kept, images } =
    settled === null || isCompactBody(settled) ? { html: settled, images: [] } : compactHtml(settled);
  return savingImages(db, images, async (trx) => {
    const result = await trx
      .updateTable('messages')
      .set({ body_html: kept })
      .where('id', '=', messageId)
      .where(sql<boolean>`body_html IS NOT DISTINCT FROM ${over.html}`)
      .where('uid', '=', String(over.uid))
      .where('folder', '=', over.folder)
      .executeTakeFirst();
    return Number(result.numUpdatedRows) > 0 ? kept : null;
  });
}
