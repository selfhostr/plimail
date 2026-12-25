// The files of a message and the pictures of its text, sent to the server once (`mailSend.uploadAttachment`) and named
// by id in the saves and the send that follow, instead of going again with each one. The bytes stay in the message:
// they go with it whenever the server no longer has one (it keeps them 24 hours) or would not take it. Nothing that goes
// wrong here may keep a draft from being saved: the save then carries everything, as it would without this file.
//
// Never for a message to be encrypted: nothing of it reaches the server in the clear.
import {
  ApiError,
  type CallResult,
  LockedError,
  type RouteById,
  route,
  SessionExpiredError,
} from '@plimail/client';
import { api } from '../../app/api.ts';
import { type ComposeDraft, draftBody, draftKeepsFiles, type SaveDraftBody } from './draft.ts';
import { INLINE_TYPES, inlineImagesOf, shownImagesOf } from './files.ts';

/** Under this, all together, files go with each save: a request of their own would cost more than it spares. */
export const UPLOAD_FROM = 256 * 1024;
/** What a save may name (spec, `inlineUploads`). */
const MAX_IDS = 100;

type Stored = CallResult<RouteById<'mailSend.uploadAttachment'>>;

/** How long a file goes with each save before its upload is tried again, when the server was only busy or away. */
export const RETRY_MS = 60_000;
/** Until when (ms) a file is not uploaded, by attachment id: it goes with each save meanwhile, as small files do. */
const refused = new Map<string, number>();
const waits = (until: number | undefined) => until !== undefined && Date.now() < until;

function bytesOf(base64: string): Uint8Array<ArrayBuffer> {
  const fast = (Uint8Array as unknown as { fromBase64?: (s: string) => Uint8Array<ArrayBuffer> }).fromBase64;
  if (fast) return fast.call(Uint8Array, base64);
  const bin = atob(base64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** The file's name as the header carries it; null for one that cannot be written (half a character). */
function headerName(filename: string): string | null {
  try {
    return encodeURIComponent(filename);
  } catch {
    return null;
  }
}

type Outcome = { stored: Stored } | { stored: null; until: number };
const NEVER: Outcome = { stored: null, until: Number.POSITIVE_INFINITY };
const later = (): Outcome => ({ stored: null, until: Date.now() + RETRY_MS });

/** Never throws. Without `stored`, the file goes with the message, and is not tried again before `until`. */
async function upload(filename: string, type: string, content: string): Promise<Outcome> {
  const r = route('mailSend.uploadAttachment');
  const name = headerName(filename);
  // The upload keeps a plain `type/subtype` only: a file that says more goes with the message, as it is.
  if (name === null || !/^[\w.+-]+\/[\w.+-]+$/.test(type)) return NEVER;
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    bytes = bytesOf(content);
  } catch {
    // Not base64 after all.
    return NEVER;
  }
  try {
    const res = await fetch(r.path, {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        Accept: 'application/json',
        'Content-Type': type,
        'X-Filename': name,
        'X-Requested-With': 'Plimail',
      },
      body: new Blob([bytes]),
    });
    if (res.status === 429 || res.status >= 500) return later();
    if (res.status !== 201) return NEVER;
    const stored = r.responses[201].safeParse(await res.json());
    return stored.success ? { stored: stored.data } : NEVER;
  } catch {
    return later();
  }
}

/** Rejects when it may still be there. */
async function deleteUpload(id: string): Promise<void> {
  try {
    await api.call(route('mailSend.deleteAttachment'), { params: { id } });
  } catch (err) {
    if (!(err instanceof ApiError && err.status === 404)) throw err;
  }
}

/** Tries to delete what a failed request left on the server: five times, then it goes by itself after a day. */
export function discard(ids: readonly string[], tries = 5): void {
  for (const id of ids)
    deleteUpload(id).catch(() => {
      if (tries > 1) setTimeout(() => discard([id], tries - 1), 15_000);
    });
}

/** Deletes what the server keeps of `files`. Rejects when one may still be there. */
export async function forgetUploads(files: ComposeDraft['attachments']): Promise<void> {
  await Promise.all(files.flatMap((a) => (a.uploadId ? [deleteUpload(a.uploadId)] : [])));
}

export function withoutUploads(d: ComposeDraft): ComposeDraft {
  if (!d.attachments.some((a) => a.uploadId)) return d;
  return { ...d, attachments: d.attachments.map(({ uploadId: _, ...a }) => a) };
}

/** The ids `from` has, on the files `to` still has. */
export function withUploadsOf(to: ComposeDraft, from: ComposeDraft): ComposeDraft {
  const ids = new Map(from.attachments.map((a) => [a.id, a.uploadId]));
  if (to.attachments.every((a) => a.uploadId === ids.get(a.id))) return to;
  return {
    ...to,
    attachments: to.attachments.map(({ uploadId: _, ...a }) => {
      const uploadId = ids.get(a.id);
      return uploadId ? { ...a, uploadId } : a;
    }),
  };
}

/** What a save asks of the message as it is now, which may have changed since the save began. */
export type Live = {
  /** The file is still attached (any file: the message is still saved in the clear). */
  wants: (attachmentId?: string) => boolean;
  /** Each id its files get, before the save itself: a save that then fails does not send them again. */
  onUploaded: (d: ComposeDraft) => void;
};

/** `d` with its files on the server: unchanged when they are small, or when the server refuses one of them. */
async function uploaded(draft: ComposeDraft, live: Live): Promise<ComposeDraft> {
  let d = draft;
  if (!draftKeepsFiles(d) || d.attachments.reduce((n, a) => n + a.size, 0) < UPLOAD_FROM) return d;
  for (const a of draft.attachments) {
    if (a.uploadId) continue;
    if (!live.wants() || waits(refused.get(a.id))) return d;
    if (live.wants(a.id)) {
      const { stored, ...no } = await upload(a.filename, a.contentType, a.content);
      if (!stored) {
        refused.set(a.id, 'until' in no ? no.until : 0);
        return d;
      }
      if (live.wants() && live.wants(a.id)) {
        const uploadId = stored.id;
        d = { ...d, attachments: d.attachments.map((x) => (x.id === a.id ? { ...x, uploadId } : x)) };
        live.onUploaded(d);
        continue;
      }
      // Taken off, or to be encrypted, while it was on its way.
      discard([stored.id]);
    }
    d = { ...d, attachments: d.attachments.filter((x) => x.id !== a.id) };
  }
  return d;
}

/** The pictures of one message's text that the server keeps, by their address in the text. */
export type Pictures = {
  /** `html` with its pictures as `upload:<id>`, and those ids; as it is, with none, when they go in the text. */
  named: (html: string) => Promise<{ html: string; ids: string[] }>;
  /** The server lost one, or failed with them: they are sent again, not before `until` (ms). In the text meanwhile. */
  lost: (until: number) => void;
  /** Deletes them from the server. Rejects when one may still be there. */
  forget: () => Promise<void>;
};

export function pictures(): Pictures {
  let known = new Map<string, string>();
  const sent = new Set<string>();
  /** Until when (ms) a picture stays in the text, by its address there. */
  const kept = new Map<string, number>();
  return {
    async named(html) {
      const size = inlineImagesOf(html).reduce((n, i) => n + i.to - i.content, 0);
      const found =
        size < UPLOAD_FROM ? [] : shownImagesOf(html).filter((i) => INLINE_TYPES.includes(i.type));
      if (found.length === 0 || found.length > MAX_IDS) return { html, ids: [] };
      const now = new Map<string, string>();
      let out = '';
      let at = 0;
      for (const i of found) {
        const src = html.slice(i.from, i.to);
        let id = now.get(src) ?? known.get(src);
        if (!id) {
          if (waits(kept.get(src))) continue;
          const { stored, ...no } = await upload('image', i.type, html.slice(i.content, i.to));
          if (stored) sent.add(stored.id);
          // A server that does not know pictures by id would save the text without them.
          if (!stored?.inline) {
            kept.set(src, 'until' in no ? no.until : Number.POSITIVE_INFINITY);
            continue;
          }
          id = stored.id;
          known.set(src, id);
        }
        now.set(src, id);
        out += `${html.slice(at, i.from)}upload:${id}`;
        at = i.to;
      }
      known = now;
      // Those taken out of the text.
      const named = new Set(now.values());
      for (const id of sent)
        if (!named.has(id))
          deleteUpload(id).then(
            () => sent.delete(id),
            () => {},
          );
      return { html: out + html.slice(at), ids: [...named] };
    },
    lost(until) {
      for (const src of known.keys()) kept.set(src, until);
      known = new Map();
    },
    async forget() {
      known = new Map();
      await Promise.all(
        [...sent].map(async (id) => {
          await deleteUpload(id);
          sent.delete(id);
        }),
      );
    },
  };
}

/** The answers after which the server has kept, and sent, nothing. */
const SAVED_NOTHING = [400, 404, 413];

/** `call` with the files named by id; once more with the files themselves when the server refuses the message so. */
export async function withFiles<T>(d: ComposeDraft, call: (d: ComposeDraft) => Promise<T>): Promise<T> {
  try {
    return await call(d);
  } catch (err) {
    const plain = withoutUploads(d);
    if (plain === d || !(err instanceof ApiError && SAVED_NOTHING.includes(err.status))) throw err;
    return call(plain);
  }
}

/** Saves `d` in Drafts. Null when the message is to be encrypted since: nothing was saved. */
export async function saveDraft(d: ComposeDraft, pics: Pictures, live: Live) {
  const save = (body: SaveDraftBody) => api.call(route('mailSend.saveDraft'), { body });
  let sent = d;
  let text: { html: string; ids: string[] } = { html: d.html, ids: [] };
  try {
    sent = await uploaded(d, live);
    if (live.wants()) text = await pics.named(sent.html);
  } catch (err) {
    console.warn('compose: the draft is saved with its files', err);
  }
  if (!live.wants()) return null;
  const body = draftBody({ ...sent, html: text.html });
  try {
    return await save(text.ids.length ? { ...body, inlineUploads: text.ids } : body);
  } catch (err) {
    const byId = !!body.uploadedAttachments || text.ids.length > 0;
    const other = err instanceof SessionExpiredError || err instanceof LockedError;
    if (!byId || other || !(err instanceof ApiError) || err.status === 429) throw err;
    // The ids are given up, and what they name does not stay on the server.
    const plain = withoutUploads(sent);
    const giveUp = (until: number) => {
      live.onUploaded(plain);
      discard(sent.attachments.flatMap((a) => (a.uploadId ? [a.uploadId] : [])));
      pics.lost(until);
    };
    if (!SAVED_NOTHING.includes(err.status)) {
      // The draft may be saved all the same: a second one now could be a second copy in Drafts. The next try, in its
      // time, carries everything.
      const until = Date.now() + RETRY_MS;
      for (const a of sent.attachments) if (a.uploadId) refused.set(a.id, until);
      giveUp(until);
      throw err;
    }
    // One of them may be gone from the server: all goes with this save, and is uploaded again by the next.
    const saved = await save(draftBody(plain));
    giveUp(0);
    return saved;
  }
}
