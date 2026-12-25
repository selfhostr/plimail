import { createHmac } from 'node:crypto';
import type { SendInput } from './input.ts';

// What a send said, kept with its idempotency key (specs/api/mail-send.md, "Idempotency of a send"), to tell a retry of
// the same message from a message corrected since. Hashes under a key of the instance only, never the text. A retry of
// the same message must never read as changed: whatever an app, or its second start, may write differently for the same
// message is left out, and a change to that alone is answered as a retry.

/** `files`: the hash of each uploaded file by its id, for a retry that names files the send has freed. */
export type SendContent = { hash: string; files: Record<string, string> };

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

/** Text without its spaces and line ends: a correction of those alone is not another message. */
const words = (s: string) => s.replace(/&nbsp;|&#160;|&#xa0;|\s+/gi, '').normalize('NFC');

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

const MARKS: Record<string, string> = { b: '**', strong: '**', i: '_', em: '_' };

/**
 * The words of an HTML text, with its bold, its italics, its list items and where its links go, as an app writes them in
 * plain text. No other tag counts: lines are written in several ways, and a picture as `data:`, `cid:` or an upload from
 * one try to the next. One pass.
 */
function htmlWords(html: string): string {
  let out = '';
  let at = 0;
  for (const m of html.matchAll(/<(\/?)([a-z][a-z0-9]*)/gi)) {
    if (m.index < at) continue;
    const end = tagEnd(html, m.index + m[0].length);
    if (end < 0) break;
    const name = (m[2] as string).toLowerCase();
    out += html.slice(at, m.index);
    if (name === 'li' && !m[1]) out += '- ';
    else if (name === 'a' && !m[1]) {
      const tag = html.slice(m.index, end);
      const href = /\shref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i.exec(tag);
      out += `[${href?.[1] ?? href?.[2] ?? href?.[3] ?? ''}]`;
    } else out += MARKS[name] ?? '';
    at = end + 1;
  }
  return words(out + html.slice(at));
}

/**
 * The content of `input`, as the app sent it. `uploads`: the ids of its last attachments, in order; `gone`: those it also
 * named that are no longer there, with the hash each had. Null for an OpenPGP message: encrypting or signing the same
 * text again gives other bytes.
 */
export function contentOf(
  key: Buffer,
  userId: string,
  input: SendInput,
  uploads: readonly string[] = [],
  gone: Readonly<Record<string, string>> = {},
): SendContent | null {
  if (input.pgp) return null;
  // Name and bytes. Not the type: an app may guess it differently for the same file.
  const hashes = input.attachments.map((a) =>
    createHmac('sha256', key)
      .update(`file\n${userId}\n${JSON.stringify(words(a.filename))}\n`)
      .update(Buffer.from(a.content, 'base64'))
      .digest('base64url'),
  );
  const files: Record<string, string> = { ...gone };
  const first = hashes.length - uploads.length;
  uploads.forEach((id, i) => {
    files[id] = hashes[first + i] as string;
  });
  const said = {
    from: [input.accountId, input.aliasId ?? null],
    to: addresses(input.to),
    cc: addresses(input.cc),
    bcc: addresses(input.bcc),
    subject: words(input.subject),
    body: input.bodyIsHtml ? htmlWords(input.body) : words(input.body),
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
  };
  const hash = createHmac('sha256', key)
    .update(`message\n${userId}\n${JSON.stringify(said)}`)
    .digest('base64url');
  return { hash, files };
}

/** Whether `now` surely says something else than `before`; one without a content (older, OpenPGP) never does. */
export const contentChanged = (before: SendContent | null, now: SendContent | null): boolean =>
  before !== null && now !== null && before.hash !== now.hash;

/** The files of `asked` that `before` knows, with their hashes, and the others. */
export function knownFiles(before: SendContent, asked: readonly string[]) {
  const gone: Record<string, string> = {};
  const others: string[] = [];
  for (const id of asked) {
    const hash = Object.hasOwn(before.files, id) ? before.files[id] : undefined;
    if (hash === undefined) others.push(id);
    else gone[id] = hash;
  }
  return { gone, others };
}
