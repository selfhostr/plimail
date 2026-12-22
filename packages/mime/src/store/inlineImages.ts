// The images of stored bodies, each kept once (table `mail_inline_images`, migration 0086).
//
// A body used to hold its images as base64 `data:` URIs, so a signature logo was stored again with every answer of a
// conversation. In `messages.body_html`, such a URI is now the reference `plimail-inline:<sha256 hex>`, and the bytes
// are in the table. Rules:
// - The change is exact: `expandInlineImages` gives back the same string, byte for byte. A URI that would not (base64
//   with spaces, no padding, stray bits) is left in the body as it is. Small ones are too: they cost less than a row.
// - Only a URI that stands alone (a whole attribute value, srcset candidate or CSS url) is taken out, so the
//   serve-time passes read the stored form as they read the whole one (`serveBody` runs them on it).
// - A body as it was before (every image inside) is still valid: the readers accept both, in any mix.
// - A reference is text of the body: a row that moves or is copied carries it. Nothing counts the references; a
//   daily pass removes the images no body names, and `used_at`, set again by every store, protects a fresh one.
// - An image that is missing stays an unresolved reference: the reader says so (`missing`), so the body is fetched
//   again instead of showing a hole.
// - A sender may write a reference in their mail. The sanitizer takes it out of every URL; as text, `compactHtml`
//   stores it with a `~` after the colon, which `expandInlineImages` takes off, so it never names an image.
import { createHash } from 'node:crypto';
import type { Database } from '@plimail/core';
import { sql } from 'kysely';
import { shownSize } from '../images/shownSize.ts';
import { sniffImageType } from '../images/sniffImageType.ts';

/** Base64 shorter than this stays in the body. */
export const MIN_INLINE_CHARS = 2048;
export const INLINE_SCHEME = 'plimail-inline:';

export interface InlineImage {
  /** sha256 of the type, a NUL and the bytes, in hex. */
  hash: string;
  type: string;
  content: Buffer;
}

/** The largest side a JPEG or a WebP can have: here a size only reserves room on a page. */
const MAX_SIDE = 65_535;

const DATA_IMAGE = /data:(image\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/]+={0,2})/g;
const REFERENCE = /plimail-inline:(~*)([0-9a-f]{64})/g;
const WRITTEN_REFERENCE = /plimail-inline:(?=~*[0-9a-f]{64})/g;
const STARTS_ALONE = /(?:["'(\s]|&quot;|&apos;|&#39;|&#34;)$/;
const ENDS_ALONE = /^(?:["'),\s]|&quot;|&apos;|&#39;|&#34;|$)/;

/** What an image that is gone becomes for a client: a URL that loads nothing. */
export const MISSING_IMAGE = 'data:,';

export function inlineImageHash(type: string, content: Uint8Array): string {
  return createHash('sha256').update(type).update('\0').update(content).digest('hex');
}

/**
 * Takes the images out of `html`, which may be stored already: references in it stay as they are. A body not
 * stored yet goes through `compactHtml`.
 */
export function extractInlineImages(html: string): { html: string; images: InlineImage[] } {
  const images = new Map<string, InlineImage>();
  const byUri = new Map<string, string>();
  const out = html.replace(DATA_IMAGE, (uri: string, type: string, base64: string, at: number) => {
    // `//` first (no image starts so): a srcset holding it reads as a remote one, which a reference would hide.
    if (base64.length < MIN_INLINE_CHARS || base64.startsWith('//')) return uri;
    const end = at + uri.length;
    if (!STARTS_ALONE.test(html.slice(Math.max(0, at - 6), at)) || !ENDS_ALONE.test(html.slice(end, end + 6)))
      return uri;
    const known = byUri.get(uri);
    if (known) return known;
    const content = Buffer.from(base64, 'base64');
    if (content.toString('base64') !== base64) return uri;
    const hash = inlineImageHash(type, content);
    images.set(hash, { hash, type, content });
    const reference = `${INLINE_SCHEME}${hash}`;
    byUri.set(uri, reference);
    return reference;
  });
  return { html: out, images: [...images.values()] };
}

/** The body to store for a whole one: its images taken out, and any reference its sender wrote made plain text. */
export function compactHtml(html: string): { html: string; images: InlineImage[] } {
  return extractInlineImages(html.replace(WRITTEN_REFERENCE, `${INLINE_SCHEME}~`));
}

/** The hashes `html` names, each once. */
export function inlineHashesOf(html: string | null | undefined): string[] {
  if (!html?.includes(INLINE_SCHEME)) return [];
  const hashes = new Set<string>();
  for (const [, written, hash] of html.matchAll(REFERENCE)) if (!written) hashes.add(hash as string);
  return [...hashes];
}

/**
 * Puts the images back as `data:` URIs. A reference `images` does not hold is listed in `missing`, and becomes
 * `absent` (by default it stays).
 */
export function expandInlineImages(
  html: string,
  images: ReadonlyMap<string, Pick<InlineImage, 'type' | 'content'>>,
  absent?: string,
): { html: string; missing: string[] } {
  return replaceInlineReferences(
    html,
    (hash) => {
      const image = images.get(hash);
      return image && `data:${image.type};base64,${image.content.toString('base64')}`;
    },
    absent,
  );
}

/** As `expandInlineImages`, with the URL `urlOf` gives for each image (undefined: missing). */
export function replaceInlineReferences(
  html: string,
  urlOf: (hash: string) => string | undefined,
  absent?: string,
): { html: string; missing: string[] } {
  if (!html.includes(INLINE_SCHEME)) return { html, missing: [] };
  const urls = new Map<string, string>();
  const missing = new Set<string>();
  const out = html.replace(REFERENCE, (reference: string, written: string, hash: string) => {
    if (written) return `${INLINE_SCHEME}${written.slice(1)}${hash}`;
    let url = urls.get(hash);
    if (url === undefined) {
      url = urlOf(hash);
      if (url === undefined) {
        missing.add(hash);
        return absent ?? reference;
      }
      urls.set(hash, url);
    }
    return url;
  });
  return { html: out, missing: [...missing] };
}

/** Stores the images, or marks them used now. Call it in the transaction that writes the body (`savingImages`). */
export async function saveInlineImages(db: Database, images: readonly InlineImage[]): Promise<void> {
  // Always in one order: two bodies with the same images stored at once cannot deadlock.
  for (const i of [...images].sort((a, b) => (a.hash < b.hash ? -1 : 1))) {
    const size = shownSize(i.content, MAX_SIDE);
    await sql`INSERT INTO mail_inline_images (hash, type, content, width, height)
      VALUES (${Buffer.from(i.hash, 'hex')}, ${i.type}, ${i.content}, ${size?.width ?? null}, ${size?.height ?? null})
      ON CONFLICT (hash) DO UPDATE SET used_at = now()`.execute(db);
  }
}

/** Saves the images, then runs `write` (the body), in one transaction: the caller's when `db` is one. */
export async function savingImages<T>(
  db: Database,
  images: readonly InlineImage[],
  write: (db: Database) => Promise<T>,
): Promise<T> {
  if (images.length === 0) return write(db);
  const run = async (trx: Database) => {
    await saveInlineImages(trx, images);
    return write(trx);
  };
  return db.isTransaction ? run(db) : db.transaction().execute(run);
}

export async function loadInlineImages(
  db: Database,
  hashes: readonly string[],
): Promise<Map<string, InlineImage>> {
  if (hashes.length === 0) return new Map();
  const { rows } = await sql<{ hash: Buffer; type: string; content: Buffer }>`
    SELECT hash, type, content FROM mail_inline_images
     WHERE hash IN (${sql.join(hashes.map((h) => Buffer.from(h, 'hex')))})`.execute(db);
  return new Map(
    rows.map((r) => {
      const hash = Buffer.from(r.hash).toString('hex');
      return [hash, { hash, type: r.type, content: Buffer.from(r.content) }];
    }),
  );
}

/** What a page needs to know of an image it loads apart. */
export interface InlineImageInfo {
  /** By its first bytes, so what its sender declared does not count; null: not a raster image. */
  type: string | null;
  /** The size it is shown at, null when its header does not say. */
  size: { width: number; height: number } | null;
}

/** The images the table holds among `hashes`, without reading them: their first bytes only. */
export async function describeInlineImages(
  db: Database,
  hashes: readonly string[],
): Promise<Map<string, InlineImageInfo>> {
  if (hashes.length === 0) return new Map();
  const { rows } = await sql<{ hash: Buffer; head: Buffer; width: number | null; height: number | null }>`
    SELECT hash, substring(content FROM 1 FOR 16) AS head, width, height FROM mail_inline_images
     WHERE hash IN (${sql.join(hashes.map((h) => Buffer.from(h, 'hex')))})`.execute(db);
  return new Map(
    rows.map((r) => [
      Buffer.from(r.hash).toString('hex'),
      {
        type: sniffImageType(r.head),
        size: r.width && r.height ? { width: r.width, height: r.height } : null,
      },
    ]),
  );
}

/** A stored body with its images back in it. `missing`: references whose image is gone. */
export async function withInlineImages(
  db: Database,
  html: string | null,
): Promise<{ html: string | null; missing: string[] }> {
  if (html === null) return { html, missing: [] };
  return expandInlineImages(html, await loadInlineImages(db, inlineHashesOf(html)));
}

/** The size, as base64, of the images the stored body of a message names. */
export async function inlineImageChars(db: Database, messageId: string): Promise<number> {
  const { rows } = await sql<{ chars: string | null }>`
    SELECT sum(4 * ceil(octet_length(content) / 3.0))::bigint AS chars FROM mail_inline_images
     WHERE hash IN (SELECT decode(r[1], 'hex') FROM messages m,
                      regexp_matches(m.body_html, ${`${INLINE_SCHEME}([0-9a-f]{64})`}, 'g') r
                     WHERE m.id = ${messageId})`.execute(db);
  return Number(rows[0]?.chars ?? 0);
}
