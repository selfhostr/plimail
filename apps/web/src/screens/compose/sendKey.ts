// The idempotency key of a send (`X-Idempotency-Key` of `mailSend.send`, `clientKey` of `mailSend.createScheduled`).
// The server answers a key it knows with the answer of the first message under it, whatever the new one says. So:
// the content unchanged keeps the key (a retry after a lost answer never sends twice), the content changed after an
// answer that never came takes a new key, but only once the person has been asked (the earlier message may have
// gone), and a definite refusal or a send that was answered frees the key (nothing is left to guard).
import { ApiError, NetworkError, ResponseMismatchError } from '@plimail/client';
import { type ComposeDraft, type SentMark, sendInput } from './draft.ts';
import { markSend, readLocal } from './localDraft.ts';

/** The code of the server for a key it knows under another content (409). */
export const SEND_CHANGED = 'send_changed';

/** What is remembered of a send whose answer may never come (the mark of its copy in this browser, localDraft.ts). */
export type Pending = SentMark;

/** The server keeps a key 24 h: a longer memory only asks a question about a message it forgot. */
const KEEP_MS = 24 * 60 * 60 * 1000;
/** Without a signed-in user (the form on its own): this page only. */
const loose = new Map<string, Pending>();

/** A short hash of a long text (the base64 of a file): the same bytes give the same value. */
function hash(text: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193);
    h2 = Math.imul(h2 + c, 0x85ebca6b) ^ (h2 >>> 13);
  }
  return `${(h1 >>> 0).toString(36)}${(h2 >>> 0).toString(36)}`;
}

/** The address alone, as one value: letter case, spaces and a display name are not a change of recipient. */
function bareAddress(r: string): string {
  const m = /<([^<>]*)>\s*$/.exec(r);
  return (m ? (m[1] ?? '') : r).trim().toLowerCase();
}

const addressesOf = (list: readonly string[] | undefined): string[] =>
  [...new Set((list ?? []).map(bareAddress))].sort();

/** A picture that goes from `data:` to `cid:`, or to another upload, is the same picture to the reader. */
const PICTURE = /(<img\b[^>]*?\bsrc\s*=\s*)(["'])(?:data:|cid:|blob:|\/api\/)[^"']*\2/gi;
const samePictures = (html: unknown): unknown =>
  typeof html === 'string' ? html.replace(PICTURE, '$1$2#picture$2') : html;

/**
 * What the reader receives, as one text: sender, recipients, subject, body, options, the quote, and the files by
 * what they are (name, type, size, bytes), never by their upload id. It is taken from the message as written, never
 * from what leaves (an encrypted body differs at every try). `extra` adds what a scheduled send also carries.
 */
export function sendFingerprint(d: ComposeDraft, extra = ''): string {
  const {
    uploadedAttachments: _ids,
    attachments: _files,
    handled: _handled,
    ...rest
  } = sendInput(d) as Record<string, unknown>;
  const files = d.attachments.map((a) => [
    a.filename,
    a.contentType,
    a.size,
    a.content ? hash(a.content) : '',
  ]);
  const norm = {
    ...rest,
    to: addressesOf(rest.to as string[]),
    cc: addressesOf(rest.cc as string[] | undefined),
    bcc: addressesOf(rest.bcc as string[] | undefined),
    subject: typeof rest.subject === 'string' ? rest.subject.trim() : rest.subject,
    body: samePictures(rest.body),
    quotedBody: samePictures(rest.quotedBody),
    quotedBodyHtml: samePictures(rest.quotedBodyHtml),
    encrypt: !!d.encrypt,
    files,
  };
  return `${extra}|${hash(JSON.stringify(norm))}`;
}

/** The tags whose meaning survives the server's cleaning and the editor, under the name they are kept by. */
const KEPT_TAGS: Record<string, string> = {
  a: 'a',
  b: 'strong',
  strong: 'strong',
  i: 'em',
  em: 'em',
  u: 'u',
  s: 's',
  strike: 's',
  del: 's',
  sub: 'sub',
  sup: 'sup',
  code: 'code',
  pre: 'pre',
  ul: 'ul',
  ol: 'ol',
  li: 'li',
  table: 'table',
  tr: 'tr',
  td: 'td',
  th: 'th',
  blockquote: 'blockquote',
  h1: 'h1',
  h2: 'h2',
  h3: 'h3',
  h4: 'h4',
  h5: 'h5',
  h6: 'h6',
  img: 'img',
};

const attrOf = (tag: string, name: string): string | null => {
  const m = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i').exec(tag);
  return m ? (m[1] ?? m[2] ?? '') : null;
};

/** A style as the server's cleaning writes it (`color: #f00` and `color:#f00` are one). */
const styleOf = (v: string): string => v.toLowerCase().replace(/\s+/g, '').replace(/;+$/, '');

/**
 * What a text says, by its words and by what survives of its markup when a server cleans it and an editor writes it
 * again: where its links lead, which pictures it holds (by address), bold, italic, underline, strike-through,
 * lists, table cells, quotes, headings and the styles written on it. Never the attributes the cleaning rewrites
 * (`<br />`, `rel`, `target`, the spacing of a style).
 */
function wordsOf(html: unknown): string {
  if (typeof html !== 'string') return '';
  return html
    .replace(/<\/?([a-z][a-z0-9]*)\b[^>]*>/gi, (tag: string, raw: string) => {
      const name = raw.toLowerCase();
      const closing = tag.startsWith('</');
      if (['br', 'p', 'div'].includes(name)) {
        const style = !closing ? attrOf(tag, 'style') : null;
        return closing || name === 'br' ? ' ' : style ? ` [${name} ${styleOf(style)}] ` : ' ';
      }
      const kept = KEPT_TAGS[name];
      if (!kept) {
        const style = !closing ? attrOf(tag, 'style') : null;
        return style ? `[${styleOf(style)}]` : '';
      }
      if (closing) return ` </${kept}> `;
      const href = kept === 'a' ? attrOf(tag, 'href') : null;
      const src = kept === 'img' ? attrOf(tag, 'src') : null;
      const style = attrOf(tag, 'style');
      const where =
        href ?? (src === null ? null : /^(?:data:|cid:|blob:|\/api\/)/i.test(src) ? '#picture' : src);
      return ` <${kept}${where !== null ? ` ${where}` : ''}${style ? ` ${styleOf(style)}` : ''}> `;
    })
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;|&#0*34;/gi, '"')
    .replace(/&#0*39;|&apos;/gi, "'")
    .replace(/&amp;/gi, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * The message by its words, who it is for and its files, never by its markup. A draft the server kept comes back
 * with its HTML cleaned by the server (`<br>` written `<br />`, styles and link attributes rewritten), so it is
 * compared by this when its mark came with such a draft: the same words are the same message, and a real change of
 * words is still told.
 */
export function looseFingerprint(d: ComposeDraft, extra = '', signatureHtml = ''): string {
  const input = sendInput(d) as Record<string, unknown>;
  const files = d.attachments.map((a) => [
    a.filename,
    a.contentType,
    a.size,
    a.content ? hash(a.content) : '',
  ]);
  const norm = {
    accountId: input.accountId,
    aliasId: input.aliasId,
    to: addressesOf(input.to as string[]),
    cc: addressesOf(input.cc as string[] | undefined),
    bcc: addressesOf(input.bcc as string[] | undefined),
    subject: typeof input.subject === 'string' ? input.subject.trim() : input.subject,
    // What a reopened draft holds in its one text: the message, the signature the server adds (`auto`) and the quote.
    words: [
      wordsOf(input.body),
      d.signature === 'auto' ? wordsOf(signatureHtml) : '',
      wordsOf(input.quotedBodyHtml) || wordsOf(input.quotedBody),
    ]
      .filter(Boolean)
      .join(' '),
    forwarded: input.forwardedAttachments ?? [],
    encrypt: !!d.encrypt,
    files,
  };
  return `${extra}|${hash(JSON.stringify(norm))}`;
}

/**
 * Is it the message of `prior` once more? A mark that came with a draft of the server is compared by its words, except
 * for a signed message: the server keeps nothing of what it says, so a change the words miss would be said to be sent.
 */
export function sameMessage(
  prior: Pick<Pending, 'fp' | 'lf' | 'loose'>,
  now: { fp: string; lf: string },
  signed: boolean,
): boolean {
  if (prior.loose && prior.lf !== undefined) return !signed && prior.lf === now.lf;
  return prior.fp === now.fp;
}

/** What a fingerprint says of the time or the mode, before its `|`. */
export const extraOf = (fp: string): string => fp.slice(0, fp.lastIndexOf('|'));
export const contentOf = (fp: string): string => fp.slice(fp.lastIndexOf('|') + 1);

export function recall(owner: string, localId: string, now = Date.now()): Pending | null {
  const p = owner ? (readLocal(owner, localId)?.send ?? null) : (loose.get(localId) ?? null);
  if (p && (typeof p.key !== 'string' || typeof p.fp !== 'string' || now - p.at > KEEP_MS)) {
    forget(owner, localId);
    return null;
  }
  return p;
}

/** Written down before the request leaves, so that a page closed or crashed meanwhile still knows the key. */
export function remember(
  owner: string,
  localId: string,
  draft: ComposeDraft,
  p: { key: string; fp: string; lf?: string; maybe?: true; when?: string },
  now = Date.now(),
) {
  const mark = { ...p, at: now };
  if (owner) markSend(owner, localId, draft, mark);
  else loose.set(localId, mark);
}

export function forget(owner: string, localId: string, draft?: ComposeDraft) {
  if (!owner) loose.delete(localId);
  else if (draft) markSend(owner, localId, draft, null);
  else {
    const held = readLocal(owner, localId);
    if (held?.send) markSend(owner, localId, held.draft, null);
  }
}

/** The words of the server's own answer to an error it did not foresee (apps/api/src/middleware.ts). */
const UNFORESEEN = 'Internal server error';
/** The code of a 5xx after which nothing went, neither this request nor an earlier one with its key: the key is free. */
export const NOT_SENT = 'not_sent';

/**
 * What an answer says of the message:
 * - `free`: nothing went, and the key is free whatever an earlier try did: the server says so with `not_sent`.
 * - `this`: nothing went for this request, but it may have been answered before the server read the key (busy, rate
 *   limit, session, lock, a message too large or refused on its own): it says nothing of an earlier try.
 * - `doubt`: the message may have gone (no answer, an answer that cannot be read, 408, 409, `check_sent`, a 5xx
 *   that does not say otherwise).
 */
export type Verdict = 'free' | 'this' | 'doubt';

export function verdictOf(err: unknown): Verdict {
  // The request left (the caller only asks once it has): what is not known to come before it, or listed as final
  // below, leaves the message in doubt. An answer cut on its way, an error of ours reading it, anything unforeseen.
  if (!(err instanceof ApiError)) return 'doubt';
  if (err.code === SEND_CHANGED) return 'doubt';
  if (err.status === 408 || err.status === 409) return 'doubt';
  if (err.status >= 500 && err.code === NOT_SENT) return 'free';
  if (err.status === 500) {
    if (err.code === CHECK_SENT) return 'doubt';
    // Without the code the sentence says nothing of an earlier try: it may be an answer of a server that does not
    // know the key, or of one that does not say.
    return isRefusalBody(err.body) ? 'this' : 'doubt';
  }
  if (err.status === 503) return 'this';
  return err.status > 500 ? 'doubt' : 'this';
}

export const CHECK_SENT = 'check_sent';

/** The server says the message may have gone: sending it again is for the person to decide. */
export const isMaybeSent = (err: unknown): boolean => err instanceof ApiError && err.code === CHECK_SENT;

/** Did the request leave it unknown whether the message went? */
export const isUncertain = (err: unknown): boolean => verdictOf(err) === 'doubt';

/** The body of a 500 the send route answers for a failed delivery: its own words, not the unforeseen error's. */
function isRefusalBody(body: unknown): boolean {
  const error = (body as { error?: unknown } | null)?.error;
  return typeof error === 'string' && error !== UNFORESEEN;
}

export const isSendChanged = (err: unknown): boolean => err instanceof ApiError && err.code === SEND_CHANGED;
