// A copy of each open message in this browser, written as it is typed: what is written survives a reload, a
// crash of the page, a session that expired, or a window drawn again from scratch, whether the server
// saved the draft or not. It is dropped when the message is sent, scheduled, closed once saved, or deleted.
// Each window holds a Web Lock under its id while it is open, so another tab does not reopen it twice.
import type { QueryClient } from '@tanstack/react-query';
import { type Attachment, type ComposeDraft, type DraftPointer, isBlank, type SentMark } from './draft.ts';
import { shownImagesOf } from './files.ts';

/** The messages to be encrypted: kept for this page only (the lock screen, another screen), never written down. */
const inMemory = new Map<string, LocalEntry>();

const PREFIX = 'plimail.compose.';

export type LocalEntry = {
  draft: ComposeDraft;
  /** When it was written (ms). */
  at: number;
  /** The server has all of it. Absent: it may not, and whoever ends the session must not drop it unsaid. */
  saved?: true;
  /** Files too large to keep in the browser: their names, to be attached again. */
  missingFiles?: string[];
  /**
   * The send asked of the server whose answer may never have come (sendKey.ts). It lives and dies with this copy:
   * kept for the author, dropped with it, never shown to another user. Never written for a message to be encrypted.
   */
  send?: SentMark;
};

export type { SentMark };

const keyOf = (user: string, id: string) => `${PREFIX}${user}.${id}`;
const lockOf = (id: string) => `${PREFIX}${id}`;

/** The signed-in user, from the cache the Gate filled; none outside the app (tests of the form alone). */
export function composeUser(queryClient: QueryClient): string | undefined {
  return queryClient.getQueryData<{ user?: { id?: string } }>(['auth.me'])?.user?.id;
}

/** The files of a message as text, written once: they are megabytes long, and only the text changes at each pause. */
const filesJson = new WeakMap<Attachment[], string>();

/** `JSON.stringify(entry)`, its keys in another order. */
function toJson(entry: LocalEntry): string {
  const { draft, ...rest } = entry;
  const { attachments, ...text } = draft;
  let files = filesJson.get(attachments);
  if (files === undefined) {
    files = JSON.stringify(attachments);
    filesJson.set(attachments, files);
  }
  return `{"draft":{"attachments":${files},${JSON.stringify(text).slice(1)},${JSON.stringify(rest).slice(1)}`;
}

/** More characters than any browser keeps for a site (5 million): not even tried. */
const NEVER_FITS = 6_000_000;

function write(key: string, entry: LocalEntry): boolean {
  try {
    localStorage.setItem(key, toJson(entry));
    return true;
  } catch {
    return false;
  }
}

/** The text without its `data:` pictures, and their names. */
function withoutPictures(html: string): { html: string; names: string[] } {
  const found = shownImagesOf(html);
  if (found.length === 0) return { html, names: [] };
  // Their addresses first, so that the parser has nothing long to read.
  let bare = '';
  let at = 0;
  for (const i of found) {
    bare += `${html.slice(at, i.from)}data:,`;
    at = i.to;
  }
  const doc = new DOMParser().parseFromString(bare + html.slice(at), 'text/html');
  const names: string[] = [];
  for (const img of doc.querySelectorAll('img[src="data:,"]')) {
    names.push(img.getAttribute('alt') || 'image');
    img.remove();
  }
  return { html: doc.body.innerHTML, names };
}

/** Keeps `draft`; a blank one that was never saved leaves nothing. False when the browser refused it. */
/** A draft without the send it came with from another window: the copy holds that itself, and may have let it go. */
const bare = (d: ComposeDraft): ComposeDraft => {
  if (!d.send) return d;
  const { send: _s, ...rest } = d;
  return rest;
};

export function keepLocal(user: string, id: string, given: ComposeDraft, saved = false): boolean {
  const draft = bare(given);
  const send = readLocal(user, id)?.send;
  const kept = writeLocal(user, id, draft, saved, send);
  // Nothing fits any more: the doubt about a send stays in this page, with the text still being typed.
  if (!kept && send) inMemory.set(keyOf(user, id), { draft, at: Date.now(), send });
  return kept;
}

function writeLocal(
  user: string,
  id: string,
  draft: ComposeDraft,
  saved: boolean,
  send: SentMark | undefined,
): boolean {
  const key = keyOf(user, id);
  inMemory.delete(key);
  if (draft.encrypt) {
    dropLocal(user, id);
    inMemory.set(key, { draft, at: Date.now(), ...(send ? { send } : {}) });
    return true;
  }
  try {
    if (isBlank(draft) && !draft.pointer) {
      localStorage.removeItem(key);
      return true;
    }
  } catch {
    return false;
  }
  const entry: LocalEntry = {
    draft,
    at: Date.now(),
    ...(saved ? { saved: true as const } : {}),
    ...(send ? { send } : {}),
  };
  const files = draft.attachments;
  if (files.reduce((n, a) => n + a.content.length, draft.html.length) <= NEVER_FITS && write(key, entry))
    return true;
  // Over the quota: the text is what matters, the files, then the pictures, are named so they can be put in again. The
  // server copy may hold them, so this one must not replace it (no pointer).
  const names = files.map((a) => a.filename);
  const bare = { ...draft, attachments: [], pointer: null };
  if (names.length > 0 && draft.html.length <= NEVER_FITS) {
    if (write(key, { ...entry, draft: bare, missingFiles: names })) return true;
  }
  const text = withoutPictures(draft.html);
  if (names.length + text.names.length === 0) return false;
  return write(key, {
    ...entry,
    draft: { ...bare, html: text.html },
    missingFiles: [...names, ...text.names],
  });
}

export function readLocal(user: string, id: string): LocalEntry | null {
  const held = inMemory.get(keyOf(user, id));
  if (held) return held;
  try {
    const raw = localStorage.getItem(keyOf(user, id));
    if (!raw) return null;
    const entry = JSON.parse(raw) as LocalEntry;
    return entry && typeof entry === 'object' && entry.draft && Array.isArray(entry.draft.to) ? entry : null;
  } catch {
    return null;
  }
}

/**
 * Writes down (`mark`) or clears (null) the send of the copy `id`. Without a copy to hold it, only a send that is
 * written down makes one. The copy of a message to be encrypted stays in this page, like the message.
 */
export function markSend(user: string, id: string, draft: ComposeDraft, mark: SentMark | null): void {
  const held = readLocal(user, id);
  if (!held && !mark) return;
  const { send: _old, ...rest } = held ?? { draft: bare(draft), at: Date.now() };
  const entry: LocalEntry = { ...rest, ...(mark ? { send: mark } : {}) };
  const key = keyOf(user, id);
  if (inMemory.has(key) || draft.encrypt) inMemory.set(key, entry);
  else if (!write(key, entry)) inMemory.set(key, entry);
}

/** What a draft saved on the server carries of a send in doubt, by where the server keeps it. */
const parkedKey = (user: string, p: DraftPointer) =>
  `${PREFIX}${user}.sent.${encodeURIComponent(`${p.accountId}/${p.folder}/${p.uid}`)}`;
const PARKED_DAY = 24 * 60 * 60 * 1000;

/**
 * A draft closed, or given to another window, with a send in doubt: the doubt waits under the address of its saved
 * copy, for whoever opens that draft again in this browser (`takeParked`). Never for a message to be encrypted.
 */
export function parkSend(user: string, pointer: DraftPointer, mark: SentMark, now = Date.now()): void {
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i) ?? '';
      if (!k.startsWith(`${PREFIX}${user}.sent.`)) continue;
      const old = JSON.parse(localStorage.getItem(k) ?? 'null') as { send?: SentMark } | null;
      if (!old?.send || now - old.send.at > PARKED_DAY) localStorage.removeItem(k);
    }
    // `saved`: the server has the text; this holds the doubt only.
    localStorage.setItem(
      parkedKey(user, pointer),
      JSON.stringify({ at: now, saved: true, send: { ...mark, loose: true } }),
    );
  } catch {
    // Storage full or blocked: the doubt is lost with this page.
  }
}

/** The doubt parked under the address of this draft, taken out; null when there is none or it is too old. */
export function takeParked(user: string, pointer: DraftPointer, now = Date.now()): SentMark | null {
  const k = parkedKey(user, pointer);
  try {
    const raw = localStorage.getItem(k);
    if (raw === null) return null;
    localStorage.removeItem(k);
    const send = (JSON.parse(raw) as { send?: SentMark }).send;
    return send && now - send.at <= PARKED_DAY ? send : null;
  } catch {
    return null;
  }
}

export function dropLocal(user: string, id: string): void {
  inMemory.delete(keyOf(user, id));
  try {
    localStorage.removeItem(keyOf(user, id));
  } catch {
    // nothing kept, nothing to drop
  }
}

/** The kept messages of `user`, oldest first. */
export function listLocal(user: string): { id: string; entry: LocalEntry }[] {
  const out: { id: string; entry: LocalEntry }[] = [];
  const prefix = `${PREFIX}${user}.`;
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key?.startsWith(prefix)) continue;
      const id = key.slice(prefix.length);
      const entry = readLocal(user, id);
      if (entry) out.push({ id, entry });
    }
  } catch {
    return [];
  }
  return out.sort((a, b) => a.entry.at - b.entry.at);
}

type Locks = {
  request: (name: string, callback: () => Promise<void>) => Promise<unknown>;
  query: () => Promise<{ held?: { name?: string }[] }>;
};
const locks = (): Locks | undefined => (globalThis.navigator as { locks?: Locks } | undefined)?.locks;

/** Marks the window `id` open in this tab until the returned function is called. */
export function holdLocal(id: string): () => void {
  let release = () => {};
  const done = new Promise<void>((resolve) => {
    release = resolve;
  });
  locks()
    ?.request(lockOf(id), () => done)
    .catch(() => {});
  return release;
}

/** The windows open in a tab of this browser (none known without Web Locks). */
export async function openElsewhere(): Promise<Set<string>> {
  const l = locks();
  if (!l) return new Set();
  try {
    const { held = [] } = await l.query();
    return new Set(
      held.map((x) => x.name ?? '').flatMap((n) => (n.startsWith(PREFIX) ? [n.slice(PREFIX.length)] : [])),
    );
  } catch {
    return new Set();
  }
}
