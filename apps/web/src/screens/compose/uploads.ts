// The files of a message and the pictures of its text, sent to the server once (`mailSend.uploadAttachment`) and named
// by id in the saves and the send that follow, instead of going again with each one. The bytes stay in the message:
// they go with it whenever the server no longer has one (it keeps them 24 hours) or would not take it.
//
// Never for a message to be encrypted: nothing of it reaches the server in the clear.
import { ApiError, type CallResult, NetworkError, type RouteById, route } from '@plimail/client';
import { api } from '../../app/api.ts';
import { type ComposeDraft, draftBody, draftKeepsFiles, type SaveDraftBody } from './draft.ts';
import { INLINE_TYPES, inlineImagesOf } from './files.ts';

/** Under this, all together, files go with each save: a request of their own would cost more than it spares. */
export const UPLOAD_FROM = 256 * 1024;
/** What a save may name (spec, `inlineUploads`). */
const MAX_IDS = 100;

type Stored = CallResult<RouteById<'mailSend.uploadAttachment'>>;

/** What the server would not keep, by attachment id: it goes with each save, as small files do. */
const refused = new Set<string>();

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

/** Null: the server refused it, or it cannot be asked. Throws when it could not be reached. */
async function upload(filename: string, type: string, content: string): Promise<Stored | null> {
  const r = route('mailSend.uploadAttachment');
  const name = headerName(filename);
  // The upload keeps a plain `type/subtype` only: a file that says more goes with the message, as it is.
  if (name === null || !/^[\w.+-]+\/[\w.+-]+$/.test(type)) return null;
  let res: Response;
  try {
    res = await fetch(r.path, {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        Accept: 'application/json',
        'Content-Type': type,
        'X-Filename': name,
        'X-Requested-With': 'Plimail',
      },
      body: new Blob([bytesOf(content)]),
    });
  } catch (err) {
    throw new NetworkError(r.id, err);
  }
  if (res.status !== 201) return null;
  const stored = r.responses[201].safeParse(await res.json().catch(() => null));
  return stored.success ? stored.data : null;
}

/** Rejects when it may still be there. */
async function deleteUpload(id: string): Promise<void> {
  try {
    await api.call(route('mailSend.deleteAttachment'), { params: { id } });
  } catch (err) {
    if (!(err instanceof ApiError && err.status === 404)) throw err;
  }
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

/** `d` with its files on the server: unchanged when they are small, or when the server refuses one of them. */
async function uploaded(draft: ComposeDraft, onUploaded: (d: ComposeDraft) => void): Promise<ComposeDraft> {
  let d = draft;
  if (!draftKeepsFiles(d) || d.attachments.reduce((n, a) => n + a.size, 0) < UPLOAD_FROM) return d;
  for (const a of draft.attachments) {
    if (a.uploadId) continue;
    const stored = refused.has(a.id) ? null : await upload(a.filename, a.contentType, a.content);
    if (!stored) {
      refused.add(a.id);
      return d;
    }
    const uploadId = stored.id;
    d = { ...d, attachments: d.attachments.map((x) => (x.id === a.id ? { ...x, uploadId } : x)) };
    onUploaded(d);
  }
  return d;
}

/** The pictures of one message's text that the server keeps, by their address in the text. */
export type Pictures = {
  /** `html` with its pictures as `upload:<id>`, and those ids; as it is, with none, when they go in the text. */
  named: (html: string) => Promise<{ html: string; ids: string[] }>;
  /** The server lost one: they go in the text until they are sent again, at the next save. */
  lost: () => void;
  /** Deletes them from the server. Rejects when one may still be there. */
  forget: () => Promise<void>;
};

export function pictures(): Pictures {
  let known = new Map<string, string>();
  const sent = new Set<string>();
  let plain = false;
  return {
    async named(html) {
      const found = inlineImagesOf(html).filter((i) => INLINE_TYPES.includes(i.type));
      const size = found.reduce((n, i) => n + i.to - i.content, 0);
      if (plain || size < UPLOAD_FROM || found.length > MAX_IDS) return { html, ids: [] };
      const now = new Map<string, string>();
      let out = '';
      let at = 0;
      for (const i of found) {
        const src = html.slice(i.from, i.to);
        let id = now.get(src) ?? known.get(src);
        if (!id) {
          const stored = await upload('image', i.type, html.slice(i.content, i.to));
          // A server that does not know pictures by id would save the text without them.
          if (stored) sent.add(stored.id);
          if (!stored?.inline) {
            plain = true;
            return { html, ids: [] };
          }
          id = stored.id;
          known.set(src, id);
        }
        now.set(src, id);
        out += `${html.slice(at, i.from)}upload:${id}`;
        at = i.to;
      }
      known = now;
      return { html: out + html.slice(at), ids: [...new Set(now.values())] };
    },
    lost() {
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

/** `call` with the files named by id; once more with the files themselves when the server has lost one. */
export async function withFiles<T>(d: ComposeDraft, call: (d: ComposeDraft) => Promise<T>): Promise<T> {
  try {
    return await call(d);
  } catch (err) {
    const plain = withoutUploads(d);
    if (plain === d || !(err instanceof ApiError && err.status === 404)) throw err;
    return call(plain);
  }
}

/**
 * Saves `d` in Drafts. `onUploaded` hears of each id its files get, before the save itself: a save that then fails
 * does not send them again.
 */
export async function saveDraft(d: ComposeDraft, pics: Pictures, onUploaded: (d: ComposeDraft) => void) {
  const save = (body: SaveDraftBody) => api.call(route('mailSend.saveDraft'), { body });
  const sent = await uploaded(d, onUploaded);
  const text = await pics.named(sent.html);
  const body = draftBody({ ...sent, html: text.html });
  try {
    return await save(text.ids.length ? { ...body, inlineUploads: text.ids } : body);
  } catch (err) {
    if (!(body.uploadedAttachments || text.ids.length) || !(err instanceof ApiError && err.status === 404))
      throw err;
    // One of them is gone from the server: all goes with this save, and is uploaded again by the next.
    const plain = withoutUploads(sent);
    onUploaded(plain);
    pics.lost();
    return save(draftBody(plain));
  }
}
