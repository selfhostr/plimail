// The images of stored bodies, each kept once (table `mail_inline_images`, migration 0086).
//
// A body used to hold its images as base64 `data:` URIs, so a signature logo was stored again with every answer of a
// conversation. In `messages.body_html`, such a URI is now the reference `plimail-inline:<sha256 hex>`, and the bytes
// are in the table. Rules:
// - The change is exact: `expandInlineImages` gives back the same string, byte for byte. A URI that would not (base64
//   with spaces, no padding, stray bits) is left in the body as it is. Small ones are too: they cost less than a row.
// - A body as it was before (every image inside) is still valid: the readers accept both, in any mix.
// - A reference is text of the body: a row that moves or is copied carries it. Nothing counts the references; a
//   daily pass removes the images no body names, and `used_at`, set again by every store, protects a fresh one.
// - An image that is missing stays an unresolved reference: the reader says so (`missing`), so the body is fetched
//   again instead of showing a hole.
// - A sender may write a reference in their mail: it names an image only for who already has its exact bytes.
import { createHash } from 'node:crypto';
import type { Database } from '@plimail/core';
import { sql } from 'kysely';
import { imageSize } from '../images/imageSize.ts';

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
const REFERENCE = /plimail-inline:([0-9a-f]{64})/g;

export function inlineImageHash(type: string, content: Uint8Array): string {
  return createHash('sha256').update(type).update('\0').update(content).digest('hex');
}

/** Takes the images out of `html`: the body to store, and the images it names, each once. */
export function extractInlineImages(html: string): { html: string; images: InlineImage[] } {
  const images = new Map<string, InlineImage>();
  const byUri = new Map<string, string>();
  const out = html.replace(DATA_IMAGE, (uri: string, type: string, base64: string) => {
    if (base64.length < MIN_INLINE_CHARS) return uri;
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

/** The hashes `html` names, each once. */
export function inlineHashesOf(html: string | null | undefined): string[] {
  if (!html?.includes(INLINE_SCHEME)) return [];
  return [...new Set(Array.from(html.matchAll(REFERENCE), (m) => m[1] as string))];
}

/** Puts the images back as `data:` URIs. A reference `images` does not hold stays, and is listed in `missing`. */
export function expandInlineImages(
  html: string,
  images: ReadonlyMap<string, Pick<InlineImage, 'type' | 'content'>>,
): { html: string; missing: string[] } {
  const uris = new Map<string, string>();
  const missing = new Set<string>();
  const out = html.replace(REFERENCE, (reference: string, hash: string) => {
    let uri = uris.get(hash);
    if (uri === undefined) {
      const image = images.get(hash);
      if (!image) {
        missing.add(hash);
        return reference;
      }
      uri = `data:${image.type};base64,${image.content.toString('base64')}`;
      uris.set(hash, uri);
    }
    return uri;
  });
  return { html: out, missing: [...missing] };
}

/** Stores the images, or marks them used now. Call it in the transaction that writes the body. */
export async function saveInlineImages(db: Database, images: readonly InlineImage[]): Promise<void> {
  // Always in one order: two bodies with the same images stored at once cannot deadlock.
  for (const i of [...images].sort((a, b) => (a.hash < b.hash ? -1 : 1))) {
    const size = imageSize(i.content, i.type, MAX_SIDE);
    await sql`INSERT INTO mail_inline_images (hash, type, content, width, height)
      VALUES (${Buffer.from(i.hash, 'hex')}, ${i.type}, ${i.content}, ${size?.width ?? null}, ${size?.height ?? null})
      ON CONFLICT (hash) DO UPDATE SET used_at = now()`.execute(db);
  }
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

/** A stored body with its images back in it. `missing`: references whose image is gone. */
export async function withInlineImages(
  db: Database,
  html: string | null,
): Promise<{ html: string | null; missing: string[] }> {
  const hashes = inlineHashesOf(html);
  if (html === null || hashes.length === 0) return { html, missing: [] };
  return expandInlineImages(html, await loadInlineImages(db, hashes));
}
