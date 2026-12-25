// The idempotency key of a send (`X-Idempotency-Key` of `mailSend.send`, `clientKey` of `mailSend.createScheduled`).
// The server answers a key it knows with the answer of the first message under it, whatever the new one says. So:
// the content unchanged keeps the key (a retry after a lost answer never sends twice), the content changed after an
// answer that never came takes a new key, but only once the person has been asked (the earlier message may have
// gone), and a definite refusal or a send that was answered frees the key (nothing is left to guard).
import { ApiError, NetworkError, ResponseMismatchError } from '@plimail/client';
import { type ComposeDraft, sendInput } from './draft.ts';

/** The code of the server for a key it knows under another content (409). */
export const SEND_CHANGED = 'send_changed';

/** What the browser remembers of a send whose answer is uncertain. */
export type Pending = { key: string; fp: string; at: number };

/** The server keeps a key 24 h: a longer memory only asks a question about a message it forgot. */
const KEEP_MS = 24 * 60 * 60 * 1000;
const PREFIX = 'plimail.sendkey.';
const memory = new Map<string, Pending>();

const slot = (owner: string, localId: string) => `${PREFIX}${owner}.${localId}`;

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
  const { uploadedAttachments: _ids, attachments: _files, ...rest } = sendInput(d) as Record<string, unknown>;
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

export function recall(owner: string, localId: string, now = Date.now()): Pending | null {
  const k = slot(owner, localId);
  let p = memory.get(k) ?? null;
  if (!p) {
    try {
      const raw = localStorage.getItem(k);
      p = raw ? (JSON.parse(raw) as Pending) : null;
    } catch {
      p = null;
    }
  }
  if (p && (typeof p.key !== 'string' || typeof p.fp !== 'string' || now - p.at > KEEP_MS)) {
    forget(owner, localId);
    return null;
  }
  return p;
}

export function remember(owner: string, localId: string, p: { key: string; fp: string }, now = Date.now()) {
  const v: Pending = { ...p, at: now };
  const k = slot(owner, localId);
  memory.set(k, v);
  try {
    localStorage.setItem(k, JSON.stringify(v));
  } catch {
    // This page still remembers it.
  }
}

export function forget(owner: string, localId: string) {
  const k = slot(owner, localId);
  memory.delete(k);
  try {
    localStorage.removeItem(k);
  } catch {
    // Nothing kept.
  }
}

/**
 * Did the request of the send, once made, leave it unknown whether the message went? No answer (network, timeout, an
 * answer that cannot be read), a 5xx other than 503 (the server may have delivered, then failed), 408, and a 409
 * (`check_sent`, or the first still going). Any other refusal is final: nothing went.
 */
export function isUncertain(err: unknown): boolean {
  if (err instanceof NetworkError || err instanceof ResponseMismatchError) return true;
  if (!(err instanceof ApiError)) return false;
  if (err.code === SEND_CHANGED) return false;
  return err.status === 408 || err.status === 409 || (err.status >= 500 && err.status !== 503);
}

export const isSendChanged = (err: unknown): boolean => err instanceof ApiError && err.code === SEND_CHANGED;
