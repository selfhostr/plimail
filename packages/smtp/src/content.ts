import { createHmac } from 'node:crypto';
import { cidKey } from './compose.ts';
import type { SendInput } from './input.ts';

// What a send said, kept with its idempotency key (specs/api/mail-send.md, "Idempotency of a send"), to tell a retry of
// the same message from a message corrected since. Hashes under a key of the instance only, never the text. A retry of
// the same message must never read as changed: whatever an app, or its second start, may write differently for the same
// message is left out, and a change to that alone is answered as a retry.

/**
 * `pictures`: those of the text in order, by their bytes; null for one whose bytes are not known. `files`: what the
 * bytes and the name of each uploaded file were, by its id, for a retry that names files the send has freed, and the bytes
 * of each `cid:` picture of the text.
 */
export type SendContent = {
  /** CONTENT_VERSION: another number was made in another way, and tells nothing. */
  v: number;
  hash: string;
  pictures: Array<string | null>;
  files: Record<string, string>;
};

const CONTENT_VERSION = 2;
/** The pictures of a text that are compared by their bytes: the place of the others counts, not what they show. */
const MAX_PICTURES = 1000;

export const SEND_CHANGED_CODE = 'send_changed';
export const SEND_CHANGED =
  'An earlier version of this message may already have been sent, without your latest changes. Check the Sent folder before sending it again.';
export const SCHEDULED_CHANGED =
  'An earlier version of this message is already scheduled or sent, without your latest changes. Check your scheduled messages first.';

/** The key of these hashes, from the instance's ENCRYPTION_KEY. */
export const contentKey = (encryptionKey: string): Buffer =>
  createHmac('sha256', encryptionKey).update('plimail send content v1').digest();

/** `Name <a@b>` or `a@b`: the address, whatever its case; the display name is not compared. */
const address = (entry: string) => (/<([^<>]*)>\s*$/.exec(entry)?.[1] ?? entry).trim().toLowerCase();
const addresses = (list: readonly string[]) => [...new Set(list.map(address))].sort();

/** Runs of spaces and line breaks as one space: a correction of those alone is not another message. */
const words = (s: string) =>
  s
    .replace(/[\u00ad\u200b\ufeff]/g, '')
    .replace(/\s{2,}|[^\S ]/g, ' ')
    .trim()
    .normalize('NFC');

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

/** The entities an app or a browser writes: the others stay as they are. */
const decoded = (html: string) =>
  !html.includes('&')
    ? html
    : html.replace(
        /&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|(amp|lt|gt|quot|apos|nbsp));/gi,
        (all, dec, hex, name) => {
          if (name) return ENTITIES[name.toLowerCase()] ?? all;
          const code = dec ? Number(dec) : Number.parseInt(hex, 16);
          return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all;
        },
      );

/** The `>` that ends a tag, from inside it: not one in a quoted attribute. */
function tagEnd(html: string, from: number): number {
  for (let i = from; i < html.length; i++) {
    const c = html[i];
    if (c === '>') return i;
    if (c === '"' || c === "'") {
      i = html.indexOf(c, i + 1);
      if (i < 0) return -1;
    }
  }
  return -1;
}

const MARKS: Record<string, string> = {
  b: '**',
  strong: '**',
  i: '_',
  em: '_',
  s: '~~',
  strike: '~~',
  del: '~~',
};
const LINES = new Set(
  'address article aside blockquote br center dd div dl dt fieldset figure footer form h1 h2 h3 h4 h5 h6 header hr li main ol p pre section table tbody td tfoot th thead tr ul'.split(
    ' ',
  ),
);
const attribute = (tag: string, name: RegExp) => {
  const m = name.exec(tag);
  return decoded(m?.[1] ?? m?.[2] ?? m?.[3] ?? '');
};
const HREF = /\shref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i;
const SRC = /\ssrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i;
const bareLink = (s: string) =>
  s
    .trim()
    .replace(/^(?:https?:\/\/|mailto:)/i, '')
    .replace(/\/$/, '');

/**
 * An HTML text as an app writes it in plain text: its words, its bold, italics and struck-through text, its list items and
 * where its links go, unless the text of the link says it. Lines are written in several ways, and count as spaces; no
 * other tag counts. One pass. `picture` hears the `src` of each picture, whose place alone is in the text.
 */
function htmlWords(html: string, picture?: (src: string) => void): string {
  const out: string[] = [];
  let link: { href: string; from: number } | null = null;
  const endLink = () => {
    if (!link) return;
    if (bareLink(words(out.slice(link.from).join(''))) !== bareLink(link.href)) out.push(`[${link.href}]`);
    link = null;
  };
  let at = 0;
  for (const m of html.matchAll(/<(\/?)([a-z][a-z0-9]*)/gi)) {
    if (m.index < at) continue;
    const end = tagEnd(html, m.index + m[0].length);
    if (end < 0) break;
    out.push(decoded(html.slice(at, m.index)));
    at = end + 1;
    const name = (m[2] as string).toLowerCase();
    if (name === 'a') {
      endLink();
      if (!m[1]) link = { href: attribute(html.slice(m.index, end), HREF), from: out.length };
    } else if (name === 'img') {
      if (picture) {
        picture(attribute(html.slice(m.index, end), SRC));
        out.push('\ufffc');
      }
    } else if (LINES.has(name)) out.push(name === 'li' && !m[1] ? ' - ' : ' ');
    else if (Object.hasOwn(MARKS, name)) out.push(MARKS[name] as string);
  }
  out.push(decoded(html.slice(at)));
  endLink();
  return words(out.join(''));
}

/** Where `files` keeps the bytes of a `cid:` picture. */
const cidFile = (key: Buffer, cid: string) =>
  `cid:${createHmac('sha256', key).update(`cid\n${cid}`).digest('base64url')}`;

export type ContentOptions = {
  /** The ids of the last attachments of the input, in order. */
  uploads?: readonly string[];
  /** Uploads it also named that are no longer there, with what `files` kept of each. */
  gone?: Readonly<Record<string, string>>;
  /** The `files` of an earlier content, to know a picture it already had. */
  known?: Readonly<Record<string, string>>;
  /** The parts read for the message: a `cid:` picture of the text is one of them. */
  parts?: ReadonlyArray<{ cid?: string; content?: unknown }>;
  /** When a scheduled message leaves. */
  sendAt?: Date;
};

/** The content of `input`, as the app sent it. Null for an OpenPGP message: the same text gives other bytes each time. */
export function contentOf(
  key: Buffer,
  userId: string,
  input: SendInput,
  { uploads = [], gone = {}, known = {}, parts = [], sendAt }: ContentOptions = {},
): SendContent | null {
  if (input.pgp) return null;
  const bytesHash = (bytes: Uint8Array) =>
    createHmac('sha256', key).update(`bytes\n${userId}\n`).update(bytes).digest('base64url');
  // Name and bytes. Not the type: an app may guess it differently for the same file.
  const hashes = input.attachments.map((a) => {
    const name = createHmac('sha256', key)
      .update(`name\n${userId}\n${words(a.filename)}`)
      .digest('base64url');
    return `${bytesHash(Buffer.from(a.content, 'base64'))}.${name}`;
  });
  const files: Record<string, string> = { ...gone };
  const first = hashes.length - uploads.length;
  uploads.forEach((id, i) => {
    files[id] = hashes[first + i] as string;
  });

  const pictures: Array<string | null> = [];
  const bytesAt = (name: string) => {
    const from = Object.hasOwn(files, name) ? files : known;
    return Object.hasOwn(from, name) ? ((from[name] as string).split('.')[0] ?? null) : null;
  };
  const partOf = new Map<string, unknown>();
  for (const p of parts) {
    const cid = p.cid === undefined ? '' : cidKey(p.cid);
    if (cid && !partOf.has(cid)) partOf.set(cid, p.content);
  }
  /** Once for each Content-ID, however often the text shows it. */
  const shown = new Map<string, string | null>();
  const cidHash = (cid: string) => {
    const before = shown.get(cid);
    if (before !== undefined) return before;
    const id = cidFile(key, cid);
    const bytes = partOf.get(cid);
    if (Buffer.isBuffer(bytes)) files[id] = bytesHash(bytes);
    const hash = bytesAt(id);
    if (hash) files[id] = hash;
    shown.set(cid, hash);
    return hash;
  };
  const picture = (src: string) => {
    if (pictures.length >= MAX_PICTURES) return;
    pictures.push(pictureHash(src));
  };
  const pictureHash = (src: string) => {
    const url = src.trim();
    if (/^data:/i.test(url)) {
      const comma = url.indexOf(',');
      const base64 = /;\s*base64\s*$/i.test(url.slice(0, Math.max(0, comma)));
      return base64 ? bytesHash(Buffer.from(url.slice(comma + 1), 'base64')) : null;
    }
    const [, form, name = ''] = /^(cid|upload):(.*)$/is.exec(url) ?? [];
    if (!form) return null;
    if (form.toLowerCase() === 'upload') return bytesAt(name.toLowerCase());
    return cidHash(cidKey(name));
  };

  const said = {
    from: [input.accountId, input.aliasId ?? null],
    to: addresses(input.to),
    cc: addresses(input.cc),
    bcc: addresses(input.bcc),
    subject: words(input.subject),
    body: input.bodyIsHtml ? htmlWords(input.body, picture) : words(input.body),
    // Read from the server at each start of an app, as text, HTML or both: whether there is one.
    quote: Boolean(input.quotedBody?.trim() || input.quotedBodyHtml?.trim()),
    replyTo: input.inReplyTo?.replace(/[<>\s]/g, '') || null,
    signature:
      typeof input.editedSignature === 'string'
        ? htmlWords(input.editedSignature)
        : input.editedSignature === undefined,
    priority: input.priority,
    receipt: input.readReceipt,
    files: [...new Set([...hashes, ...Object.values(gone)])].sort(),
    // An inline picture of the quote is one of its pictures.
    forwarded: [
      ...input.forwardedAttachments.filter((f) => !f.contentId).map((f) => `${f.messageId} ${f.part}`),
      ...input.forwardedMessages,
    ]
      .map((s) => s.toLowerCase())
      .sort(),
    // To the minute, as the apps let it be chosen.
    at: sendAt ? Math.floor(sendAt.getTime() / 60_000) : null,
  };
  const hash = createHmac('sha256', key)
    .update(`message\n${userId}\n${JSON.stringify(said)}`)
    .digest('base64url');
  return { v: CONTENT_VERSION, hash, pictures, files };
}

/**
 * Whether `now` surely says something else than `before`. Never for one without a content (older, OpenPGP) or made by
 * another version, nor for a picture either of them does not know.
 */
export function contentChanged(before: SendContent | null, now: SendContent | null): boolean {
  if (!before || !now || before.v !== now.v) return false;
  // The same hash has as many pictures, at the same places.
  return (
    before.hash !== now.hash ||
    before.pictures.some((p, i) => {
      const other = now.pictures[i];
      return p !== null && other != null && p !== other;
    })
  );
}

/** The files of `asked` that `before` knows, with their hashes, and the others. */
export function knownFiles(before: SendContent, asked: readonly string[]) {
  const gone: Record<string, string> = {};
  const others: string[] = [];
  for (const id of asked) {
    const hash = before.files && Object.hasOwn(before.files, id) ? before.files[id] : undefined;
    if (hash === undefined) others.push(id);
    else gone[id] = hash;
  }
  return { gone, others };
}
