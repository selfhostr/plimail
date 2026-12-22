// The images of stored bodies, each kept once (table `mail_inline_images`, migration 0086).
//
// A body used to hold its images as base64 `data:` URIs, so a signature logo was stored again with every answer of a
// conversation. In `messages.body_html`, such a URI is now the reference `plimail-inline:<sha256 hex>`, and the bytes
// are in the table. Rules:
// - The change is exact: `expandInlineImages` gives back the same string, byte for byte. A URI that would not (base64
//   with spaces, no padding, stray bits) is left in the body as it is. Small ones are too: they cost less than a row.
// - Only a URI that is the whole of a quoted attribute, a srcset candidate or a CSS url() is taken out, so the
//   serve-time passes read the stored form as they read the whole one (`serveBody` runs them on it), and none is
//   part of a longer URL, which would carry our hash to its host.
// - A body as it was before (every image inside) is still valid: the readers accept both, in any mix.
// - A reference is text of the body: a row that moves or is copied carries it. Nothing counts the references; a
//   daily pass removes the images no body names and no store used for 7 days (`saveInlineImages`).
// - An image that is missing stays an unresolved reference: the reader says so (`missing`), so the body is fetched
//   again instead of showing a hole.
// - A sender may write a reference in their mail. The sanitizer takes it out of every URL; as text, `compactHtml`
//   stores it with a `~` after the colon, which `expandInlineImages` takes off, so it never names an image. A body
//   is therefore expanded once: a second time, the text it freed would name one.
import { createHash } from 'node:crypto';
import type { Database } from '@plimail/core';
import { sql } from 'kysely';
import { imageSize } from '../images/imageSize.ts';
import { sealStyleText } from '../sanitize/css.ts';
import { mapSrcset } from '../sanitize/remoteImages.ts';
import { type AttrEdit, editTag, scanTags } from '../sanitize/tags.ts';

/** Base64 shorter than this stays in the body. */
export const MIN_INLINE_CHARS = 2048;
export const INLINE_SCHEME = 'plimail-inline:';

export interface InlineImage {
  /** sha256 of the type, a NUL and the bytes, in hex. */
  hash: string;
  type: string;
  /** The image as a `data:` URI. */
  uri: string;
  /** The bytes, decoded from `uri` when first asked for. */
  content: Buffer;
}

/** The largest side a JPEG or a WebP can have: here a size only reserves room on a page. */
const MAX_SIDE = 65_535;

const DATA_IMAGE = /^data:(image\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/]+={0,2})$/;
// Padded as an encoder pads, with no stray bit in the last character: decoding and encoding gives it back.
const CANONICAL_END = /(?:[^=]{4}|[^=]{2}[AEIMQUYcgkosw048]=|[^=][AQgw]==)$/;
const URL_ATTRS = new Set(['src', 'background', 'poster']);
const URL_OPEN = /url\(\s*/gi;
const URL_CLOSE = /\s*\)/y;
const BARE_URL = /[^\s"'()]*/y;
// As CSS writes them, and as an attribute does.
const QUOTES = ['"', "'", '&quot;', '&#39;', '&#34;'];
const REFERENCE = /plimail-inline:(~*)([0-9a-f]{64})/g;
const WRITTEN_REFERENCE = /plimail-inline:(?=~*[0-9a-f]{64})/g;

/** What an image that is gone becomes for a client: a URL that loads nothing. */
export const MISSING_IMAGE = 'data:,';

export function inlineImageHash(type: string, content: Uint8Array): string {
  return createHash('sha256').update(type).update('\0').update(content).digest('hex');
}

/** One image from its URI. The bytes are not kept unless `content` is read. */
function imageOf(hash: string, type: string, uri: string): InlineImage {
  let content: Buffer | undefined;
  return {
    hash,
    type,
    uri,
    get content() {
      content ??= bytesOf(uri);
      return content;
    },
  };
}

const bytesOf = (uri: string): Buffer => Buffer.from(uri.slice(uri.indexOf(',') + 1), 'base64');

/**
 * CSS (a <style> text, or an attribute as written) with the URL of each url() through `map` (null: it stays). A
 * token is read whole, so a `url(` inside another URL is not taken for one.
 */
function mapCssUrls(css: string, map: (url: string) => string | null): string {
  let out = '';
  let copied = 0;
  URL_OPEN.lastIndex = 0;
  for (let m = URL_OPEN.exec(css); m; m = URL_OPEN.exec(css)) {
    let start = URL_OPEN.lastIndex;
    let end: number;
    const quote = QUOTES.find((q) => css.startsWith(q, start));
    if (quote) {
      start += quote.length;
      end = css.indexOf(quote, start);
      if (end === -1) continue;
    } else {
      BARE_URL.lastIndex = start;
      end = start + (BARE_URL.exec(css)?.[0].length ?? 0);
    }
    URL_CLOSE.lastIndex = end + (quote?.length ?? 0);
    if (!URL_CLOSE.test(css)) continue;
    URL_OPEN.lastIndex = URL_CLOSE.lastIndex;
    const mapped = map(css.slice(start, end));
    if (mapped === null) continue;
    out += css.slice(copied, start) + mapped;
    copied = end;
  }
  return out + css.slice(copied);
}

/**
 * Takes the images out of `html`, which may be stored already: references in it stay as they are. A body not
 * stored yet goes through `compactHtml`.
 */
export function extractInlineImages(html: string): { html: string; images: InlineImage[] } {
  if (!html.includes('data:image/')) return { html, images: [] };
  const images = new Map<string, InlineImage>();
  const byUri = new Map<string, string>();

  /** The reference that takes the place of `value`, white space around it kept, or null: it stays. */
  const taken = (value: string): string | null => {
    if (value.length < MIN_INLINE_CHARS) return null;
    const uri = value.trim();
    let reference = byUri.get(uri);
    if (reference === undefined) {
      const [, type, base64] = DATA_IMAGE.exec(uri) ?? [];
      if (!type || !base64 || base64.length < MIN_INLINE_CHARS) return null;
      if (base64.length % 4 !== 0 || !CANONICAL_END.test(base64.slice(-4))) return null;
      // `//` first (no image starts so): a srcset holding it reads as a remote one, which a reference would hide.
      if (base64.startsWith('//')) return null;
      const hash = createHash('sha256').update(type).update('\0').update(base64, 'base64').digest('hex');
      if (!images.has(hash)) images.set(hash, imageOf(hash, type, uri));
      reference = `${INLINE_SCHEME}${hash}`;
      byUri.set(uri, reference);
    }
    const at = value.indexOf(uri);
    return value.slice(0, at) + reference + value.slice(at + uri.length);
  };
  const out = scanTags(html, {
    tag(tag) {
      const edits: AttrEdit[] = [];
      for (const attr of tag.attrs) {
        if (!attr.quote || attr.value.length < MIN_INLINE_CHARS) continue;
        let value: string | null = null;
        if (URL_ATTRS.has(attr.name)) value = taken(attr.value);
        else if (attr.name === 'srcset') value = mapSrcset(attr.value, (url) => taken(url) ?? url);
        else if (attr.name === 'style') value = mapCssUrls(attr.value, taken);
        if (value !== null && value !== attr.value) edits.push({ attr, value });
      }
      return edits.length ? editTag(tag, edits) : undefined;
    },
    // scanTags seals what it writes back: CSS that sealing would change stays as it is, images included.
    style: (css) => (sealStyleText(css) === css ? mapCssUrls(css, taken) : css),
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
 * Puts the images back as `data:` URIs, once per body (see the top of this file). A reference `images` does not hold
 * is listed in `missing`, and becomes `absent` (by default it stays).
 */
export function expandInlineImages(
  html: string,
  images: ReadonlyMap<string, Pick<InlineImage, 'uri'>>,
  absent?: string,
): { html: string; missing: string[] } {
  if (!html.includes(INLINE_SCHEME)) return { html, missing: [] };
  const missing = new Set<string>();
  const out = html.replace(REFERENCE, (reference: string, written: string, hash: string) => {
    if (written) return `${INLINE_SCHEME}${written.slice(1)}${hash}`;
    const image = images.get(hash);
    if (image) return image.uri;
    missing.add(hash);
    return absent ?? reference;
  });
  return { html: out, missing: [...missing] };
}

/** Images of one statement: enough for thousands of small ones, and never many big ones at once. */
const GROUP_ROWS = 500;
const GROUP_BYTES = 2 * 1024 * 1024;

function groupsOf<T>(items: readonly T[], sizeOf: (item: T) => number): T[][] {
  const groups: T[][] = [];
  let bytes = 0;
  for (const item of items) {
    const size = sizeOf(item);
    let group = groups.at(-1);
    if (!group || group.length >= GROUP_ROWS || bytes + size > GROUP_BYTES) {
      group = [];
      groups.push(group);
      bytes = 0;
    }
    group.push(item);
    bytes += size;
  }
  return groups;
}

const hashList = (hashes: readonly string[]) =>
  sql.join(hashes.map((h) => sql`${Buffer.from(h, 'hex')}::bytea`));

const DEADLOCK = '40P01';
const DEADLOCK_TRIES = 5;

/**
 * Makes sure the table holds the images, used today: the daily cleanup takes those unused for 7 days that no body
 * names, so an image saved here is safe long before its body lands. One statement does both, and it must: between an
 * INSERT that finds the row and an UPDATE that marks it, the cleanup can delete it. Here the conflicting row is locked
 * first, and a row the cleanup is deleting is waited for, then inserted again.
 *
 * Each statement commits by itself, before the body is written: a row locked until a body lands would hold up every
 * other body with the same logo. In a transaction of the caller the rows stay locked until its end: keep it short.
 */
export async function saveInlineImages(db: Database, images: readonly InlineImage[]): Promise<void> {
  // In one order everywhere, so that two stores cannot wait for each other. The cleanup has its own order: when it
  // meets a store and Postgres stops the store, it tries again (a transaction of the caller is lost, and throws).
  const sorted = [...new Map(images.map((i) => [i.hash, i])).values()].sort((a, b) =>
    a.hash < b.hash ? -1 : 1,
  );
  for (const group of groupsOf(sorted, (i) => i.uri.length)) {
    for (let attempt = 1; ; attempt++) {
      try {
        await upsertImages(db, group);
        break;
      } catch (err) {
        const again = (err as { code?: string }).code === DEADLOCK && !db.isTransaction;
        if (!again || attempt === DEADLOCK_TRIES) throw err;
      }
    }
  }
}

async function upsertImages(db: Database, images: readonly InlineImage[]): Promise<void> {
  const values = images.map((i) => {
    const content = bytesOf(i.uri);
    const size = imageSize(content, i.type, MAX_SIDE);
    return sql`(${Buffer.from(i.hash, 'hex')}::bytea, ${i.type}, ${content}::bytea,
      ${size?.width ?? null}::int, ${size?.height ?? null}::int)`;
  });
  await sql`INSERT INTO mail_inline_images AS i (hash, type, content, width, height) VALUES ${sql.join(values)}
    ON CONFLICT (hash) DO UPDATE SET used_at = now() WHERE i.used_at < now() - interval '1 day'`.execute(db);
}

/** Saves the images, then runs `write` (the body). A caller's transaction is used for both. */
export async function savingImages<T>(
  db: Database,
  images: readonly InlineImage[],
  write: (db: Database) => Promise<T>,
): Promise<T> {
  await saveInlineImages(db, images);
  return write(db);
}

/**
 * The images, as text: the database encodes them, so their bytes never pass through this process. A few at a time,
 * since each row is in memory twice while it is received.
 */
export async function loadInlineImages(
  db: Database,
  hashes: readonly string[],
): Promise<Map<string, InlineImage>> {
  const images = new Map<string, InlineImage>();
  if (hashes.length === 0) return images;
  const { rows: sizes } = await sql<{ hash: string; bytes: number }>`
    SELECT encode(hash, 'hex') AS hash, octet_length(content) AS bytes FROM mail_inline_images
     WHERE hash IN (${hashList(hashes)})`.execute(db);
  for (const group of groupsOf(sizes, (s) => s.bytes)) {
    const { rows } = await sql<{ hash: string; type: string; uri: string }>`
      SELECT encode(hash, 'hex') AS hash, type,
             'data:' || type || ';base64,' || replace(encode(content, 'base64'), E'\\n', '') AS uri
        FROM mail_inline_images WHERE hash IN (${hashList(group.map((g) => g.hash))})`.execute(db);
    for (const r of rows) images.set(r.hash, imageOf(r.hash, r.type, r.uri));
  }
  return images;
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
