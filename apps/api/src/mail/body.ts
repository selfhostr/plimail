// The reading pane: body, headers, Bcc, attachments, ZIP and raw source (specs/api/mail-read.md).
// The body comes from Postgres when stored, else from the engine, then is sanitized and stored.
import { deflateRawSync } from 'node:zlib';
import type { Database } from '@plimail/core';
import {
  blockRemoteImages,
  proxyRemoteImages,
  sanitizeEmail,
  splitDarkScheme,
  storeBody,
  withoutCidMarker,
} from '@plimail/mime';
import type { MailOps } from './engine.ts';
import { refOf } from './store.ts';

export const BODY_FETCH_TIMEOUT_MS = 40_000;
export const MAX_ATTACHMENT_BYTES = 50 * 1024 * 1024;
export const MAX_ZIP_BYTES = 150 * 1024 * 1024;
export const MAX_ZIP_FILES = 100;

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
  from_email: string | null;
  body_html: string | null;
  body_text: string | null;
  attachments: unknown;
  bcc_addresses: unknown;
  sender_email: string | null;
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
      'm.from_email',
      'm.from_name',
      'm.body_html',
      'm.body_text',
      'm.attachments',
      'm.bcc_addresses',
      'm.sender_email',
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
    .where('m.id', '=', id)
    .where('a.user_id', '=', userId)
    .executeTakeFirst();
  return row as BodyRow | undefined;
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

export type ImagePrefs = { block: boolean; addresses: string[]; domains: string[] };

export async function imagePrefs(db: Database, userId: string): Promise<ImagePrefs> {
  const row = await db.selectFrom('users').select('preferences').where('id', '=', userId).executeTakeFirst();
  const p = (row?.preferences ?? {}) as Record<string, unknown>;
  const list = (p.imageWhitelist ?? {}) as Record<string, unknown>;
  const strings = (v: unknown) =>
    Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').map((x) => x.toLowerCase()) : [];
  return {
    block: p.blockRemoteImages !== false,
    addresses: strings(list.addresses),
    domains: strings(list.domains),
  };
}

/** Remote images stay blocked unless the preference, the sender or its domain (or a parent) allows them. */
export function imagesBlocked(prefs: ImagePrefs, sender: string | null, forceShow: boolean): boolean {
  if (forceShow || !prefs.block) return false;
  const from = (sender ?? '').toLowerCase();
  if (from && prefs.addresses.includes(from)) return false;
  const domain = from.split('@')[1] ?? '';
  const labels = domain.split('.');
  for (let i = 0; i < labels.length - 1; i++) {
    if (prefs.domains.includes(labels.slice(i).join('.'))) return false;
  }
  return true;
}

export type BodyOptions = { remoteImages: boolean; original: boolean };

/** Fetches the body from the engine when none is stored, then stores it. Throws engine errors. */
export async function loadBody(db: Database, ops: MailOps, row: BodyRow): Promise<BodyRow> {
  if (row.body_html !== null || row.body_text !== null) return row;
  const fetched = await withTimeout(ops.fetchBody(refOf(row)), BODY_FETCH_TIMEOUT_MS);
  const html = fetched.html ? sanitizeEmail(fetched.html, { onWarning: () => {} }) : null;
  const attachments = fetched.attachments.map((a) => ({
    part: a.partId,
    filename: a.filename ?? '',
    type: a.contentType,
    size: a.size,
  }));
  const text = fetched.text;
  const snippet = (text ?? '').replace(/\s+/g, ' ').trim().slice(0, 200);
  await storeBody(
    db,
    row.id,
    { html, text, attachments, snippet },
    { over: { html: row.body_html, text: row.body_text, uid: row.uid, folder: row.folder } },
  ).catch(() => false);
  return { ...row, body_html: html, body_text: text, attachments };
}

/** The served body: dark CSS split out, remote images blocked or proxied for this response only. */
export function serveBody(row: BodyRow, prefs: ImagePrefs, opts: BodyOptions) {
  const blocked = imagesBlocked(prefs, row.from_email, opts.remoteImages);
  let html: string | null = null;
  let darkCss: string | null = null;
  let lightOnly = false;
  let hasBlocked = false;
  let trackers = 0;
  const stored = withoutCidMarker(row.body_html);
  if (stored) {
    const parts = splitDarkScheme(stored);
    darkCss = parts.darkCss;
    lightOnly = parts.lightOnly;
    if (blocked) {
      html = blockRemoteImages(parts.html);
      hasBlocked = html !== parts.html;
    } else {
      const stats: { trackers?: number } = {};
      html = proxyRemoteImages(
        parts.html,
        (raw, width) =>
          `/api/mail/messages/${row.id}/image?u=${encodeURIComponent(raw)}${width ? `&w=${width}` : ''}`,
        stats,
      );
      trackers = stats.trackers ?? 0;
    }
  }
  const sender = row.sender_email && row.sender_email.toLowerCase() !== (row.from_email ?? '').toLowerCase();
  return {
    html,
    darkCss,
    lightOnly,
    inlineImagesFitted: false,
    text: row.body_text,
    attachments: attachmentsOf(row.attachments),
    pgp: null,
    hasBlockedRemoteImages: hasBlocked,
    remoteImagesBlocked: blocked,
    remoteImagesProxied: !blocked,
    trackersBlocked: trackers,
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

/** The Bcc header of a raw header block, unfolded and split into addresses. */
export function bccFromHeaders(headers: string): Address[] {
  const unfolded = headers.replace(/\r?\n[ \t]+/g, ' ');
  const line = unfolded.split(/\r?\n/).find((l) => /^bcc:/i.test(l));
  if (!line) return [];
  const value = line.slice(line.indexOf(':') + 1);
  const out: Address[] = [];
  for (const part of value.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/)) {
    const m = part.match(/^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/);
    if (m) out.push({ name: (m[1] ?? '').trim(), email: (m[2] ?? '').trim() });
    else if (part.trim()) out.push({ name: '', email: part.trim() });
  }
  return out;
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

/** `attachment; filename="<ascii>"; filename*=UTF-8''<encoded>`, with a cleaned name. */
export function contentDisposition(name: string): string {
  const cleaned =
    name
      .replace(/[/\\]/g, '_')
      // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what it removes
      .replace(/[\x00-\x1f\x7f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')
      .slice(0, 255)
      .trim() || 'attachment';
  const ascii = cleaned.replace(/[^\x20-\x7e]|["\\]/g, '_');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(cleaned)}`;
}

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
