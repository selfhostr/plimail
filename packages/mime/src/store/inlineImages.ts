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
// - A body with an image taken out STARTS with INLINE_MARKER, and references are read in such a body only. Any other
//   body is whole, whatever it says: one stored before may hold the text of a reference that a sender wrote.
// - A reference is text of the body: a row that moves or is copied carries it. Nothing counts the references; a
//   daily pass removes the images no body names and no store used for 7 days (`saveInlineImages`).
// - An image that is missing stays an unresolved reference: the reader says so (`missing`), so the body is fetched
//   again instead of showing a hole.
// - A sender may write a reference in their mail: the sanitizer takes it out of every URL, and in a body with the
//   marker the text of one is stored with a `~` after the colon, which `expandInlineImages` takes off.
// - A sender cannot write the marker: the sanitizer removes every comment. Our own drafts are stored unsanitized, so a
//   whole body that starts with it gets a second one, and comes back with its own.
// - A body is expanded once. What comes out has no marker, so it is never read as having references again.
import { createHash, randomBytes } from 'node:crypto';
import type { Database } from '@plimail/core';
import { sql } from 'kysely';
import { shownSize } from '../images/shownSize.ts';
import { sniffImageType } from '../images/sniffImageType.ts';
import { sealStyleText } from '../sanitize/css.ts';
import { unescapedCss } from '../sanitize/localUrls.ts';
import { mapSrcset } from '../sanitize/remoteImages.ts';
import { type AttrEdit, editTag, scanTags } from '../sanitize/tags.ts';
import { decodeAttr } from '../sanitize/text.ts';

/** Base64 shorter than this stays in the body. */
export const MIN_INLINE_CHARS = 2048;
const INLINE_SCHEME = 'plimail-inline:';
/** The start of every body that has references, and of no other. In SQL: `starts_with(body_html, '<marker>')`. */
export const INLINE_MARKER = '<!--plimail-inline:1-->';
/**
 * The most characters of images put back in one body. A larger body keeps its images, so a stored one over it is not
 * ours, or is damaged (one image named thousands of times).
 */
export const MAX_INLINE_CHARS = 64 * 1024 * 1024;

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

function extractInlineImages(html: string): { html: string; images: InlineImage[] } {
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

const writtenAsText = (html: string): string => html.replace(WRITTEN_REFERENCE, `${INLINE_SCHEME}~`);

// Text that spells a reference only once an entity or a CSS escape is decoded. A serve-time pass that rewrites a style
// would write it in full, after `compactHtml` looked.
const hidesReference = (html: string): boolean => {
  const count = (text: string) => text.match(WRITTEN_REFERENCE)?.length ?? 0;
  const decoded = unescapedCss(decodeAttr(html));
  return decoded !== html && count(decoded) > count(html);
};

/**
 * The body to store for a whole one, and the images it names. The same body when it has no image to take out. Not for
 * a stored body with the marker (`isCompactBody`): it would be taken for a whole one that starts with it.
 */
export function compactHtml(whole: string): { html: string; images: InlineImage[] } {
  const forged = whole.startsWith(INLINE_MARKER);
  if (whole.length <= MAX_INLINE_CHARS && (forged || whole.includes('data:image/'))) {
    const { html, images } = extractInlineImages(writtenAsText(whole));
    if (images.length > 0 && !hidesReference(html)) return { html: INLINE_MARKER + html, images };
  }
  return { html: forged ? INLINE_MARKER + writtenAsText(whole) : whole, images: [] };
}

/** Whether a stored body has references: any other holds its images, if it has some. */
export const isCompactBody = (stored: string | null | undefined): stored is string =>
  !!stored?.startsWith(INLINE_MARKER);

/** The hashes a stored body names, each once. */
export function inlineHashesOf(stored: string | null | undefined): string[] {
  if (!isCompactBody(stored)) return [];
  const hashes = new Set<string>();
  for (const [, written, hash] of stored.matchAll(REFERENCE)) if (!written) hashes.add(hash as string);
  return [...hashes];
}

/** The images of a body are more than MAX_INLINE_CHARS: its readers take them for missing. */
export class InlineImagesTooLarge extends Error {
  override name = 'InlineImagesTooLarge';
  constructor(chars: number) {
    super(`The images of a stored body take ${chars} characters, more than ${MAX_INLINE_CHARS}`);
  }
}

/** Throws InlineImagesTooLarge when the images a stored body names, each time it does, are too much to put back. */
export function checkInlineSize(stored: string | null, charsOf: (hash: string) => number): void {
  if (!isCompactBody(stored)) return;
  let chars = 0;
  for (const [, written, hash] of stored.matchAll(REFERENCE)) if (!written) chars += charsOf(hash as string);
  if (chars > MAX_INLINE_CHARS) throw new InlineImagesTooLarge(chars);
}

/**
 * The whole body of a stored one, its images back as `data:` URIs. A reference `images` does not hold is listed in
 * `missing`, and becomes `absent` (by default it stays). Throws InlineImagesTooLarge.
 */
export function expandInlineImages(
  stored: string,
  images: ReadonlyMap<string, Pick<InlineImage, 'uri'>>,
  absent?: string,
): { html: string; missing: string[] } {
  if (!isCompactBody(stored)) return { html: stored, missing: [] };
  checkInlineSize(stored, (hash) => images.get(hash)?.uri.length ?? 0);
  const missing = new Set<string>();
  const html = stored
    .slice(INLINE_MARKER.length)
    .replace(REFERENCE, (reference: string, written: string, hash: string) => {
      if (written) return `${INLINE_SCHEME}${written.slice(1)}${hash}`;
      const image = images.get(hash);
      if (image) return image.uri;
      missing.add(hash);
      return absent ?? reference;
    });
  return { html, missing: [...missing] };
}

/** A stored body whose text is about to be rewritten: `html` has no marker, and each reference of ours is `held` + hash. */
export interface HeldBody {
  html: string;
  held: string;
}

/**
 * For the passes that run before the images are put back. They delete CSS, which joins the text on both sides, and
 * that can spell a reference nobody stored. So ours get a random name first, which no text of the sender can have,
 * and `fillInlineImages` reads that name only. The sender's own text is freed here.
 */
export function holdInlineImages(stored: string): HeldBody {
  const held = `${INLINE_SCHEME}${randomBytes(16).toString('hex')}-`;
  if (!isCompactBody(stored)) return { html: stored, held };
  const html = stored
    .slice(INLINE_MARKER.length)
    .replace(REFERENCE, (_reference: string, written: string, hash: string) =>
      written ? `${INLINE_SCHEME}${written.slice(1)}${hash}` : held + hash,
    );
  return { html, held };
}

// What stands on each side of a reference where `compactHtml` writes one: a quote, a parenthesis, a space, a comma.
const BEFORE_URL = /(?:["'(,\s]|&quot;|&#39;|&#34;)$/;
const AFTER_URL = /^(?:["'),\s]|&quot;|&#39;|&#34;)/;

/**
 * Puts the images back in a part of a held body: the URI `images` gives, or `absent`. Also `absent` where a deletion
 * brought other text next to the reference: `*` before a URL that starts with `/`, or after one that ends with it,
 * would close or open a CSS comment. Between those characters, a URL of ours changes nothing around it.
 */
export function fillInlineImages(
  part: string,
  held: string,
  images: ReadonlyMap<string, Pick<InlineImage, 'uri'>>,
  absent: string,
): string {
  let chars = 0;
  return part.replace(
    new RegExp(`${held}([0-9a-f]{64})`, 'g'),
    (reference: string, hash: string, at: number) => {
      const end = at + reference.length;
      const alone =
        BEFORE_URL.test(part.slice(Math.max(0, at - 6), at)) && AFTER_URL.test(part.slice(end, end + 6));
      const uri = alone ? images.get(hash)?.uri : undefined;
      if (uri === undefined) return absent;
      chars += uri.length;
      if (chars > MAX_INLINE_CHARS) throw new InlineImagesTooLarge(chars);
      return uri;
    },
  );
}

/** A stored body for who reads its words or its links only: no marker, the sender's text as written, no image read. */
export function withoutInlineMarker(stored: string): string {
  return expandInlineImages(stored, new Map()).html;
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
    const size = shownSize(content, MAX_SIDE);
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
 * since each row is in memory twice while it is received. Throws InlineImagesTooLarge.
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
  const chars = sizes.reduce((sum, s) => sum + 4 * Math.ceil(s.bytes / 3), 0);
  if (chars > MAX_INLINE_CHARS) throw new InlineImagesTooLarge(chars);
  for (const group of groupsOf(sizes, (s) => s.bytes)) {
    const { rows } = await sql<{ hash: string; type: string; uri: string }>`
      SELECT encode(hash, 'hex') AS hash, type,
             'data:' || type || ';base64,' || replace(encode(content, 'base64'), E'\\n', '') AS uri
        FROM mail_inline_images WHERE hash IN (${hashList(group.map((g) => g.hash))})`.execute(db);
    for (const r of rows) images.set(r.hash, imageOf(r.hash, r.type, r.uri));
  }
  return images;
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
  const { rows } = await sql<{ hash: string; head: Buffer; width: number | null; height: number | null }>`
    SELECT encode(hash, 'hex') AS hash, substring(content FROM 1 FOR 16) AS head, width, height
      FROM mail_inline_images WHERE hash IN (${hashList(hashes)})`.execute(db);
  return new Map(
    rows.map((r) => [
      r.hash,
      {
        type: sniffImageType(r.head),
        size: r.width && r.height ? { width: r.width, height: r.height } : null,
      },
    ]),
  );
}

/** A stored body with its images back in it. `missing`: references whose image is gone, or all when they are too much. */
export async function withInlineImages(
  db: Database,
  stored: string | null,
): Promise<{ html: string | null; missing: string[] }> {
  if (!isCompactBody(stored)) return { html: stored, missing: [] };
  try {
    return expandInlineImages(stored, await loadInlineImages(db, inlineHashesOf(stored)));
  } catch (err) {
    if (!(err instanceof InlineImagesTooLarge)) throw err;
    return expandInlineImages(stored, new Map());
  }
}

/** The size, as base64, of the images the stored body of a message names. */
export async function inlineImageChars(db: Database, messageId: string): Promise<number> {
  const { rows } = await sql<{ chars: string | null }>`
    SELECT sum(4 * ceil(octet_length(content) / 3.0))::bigint AS chars FROM mail_inline_images
     WHERE hash IN (SELECT decode(r[1], 'hex') FROM messages m,
                      regexp_matches(m.body_html, ${`${INLINE_SCHEME}([0-9a-f]{64})`}, 'g') r
                     WHERE m.id = ${messageId} AND starts_with(m.body_html, ${INLINE_MARKER}))`.execute(db);
  return Number(rows[0]?.chars ?? 0);
}
