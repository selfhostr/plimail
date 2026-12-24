// The files given to the assistant: sent to our server as soon as they are chosen, dropped or pasted, so that the
// chip says whether they can be read before anything is asked (specs/api/ai.md#files). They stay above the field, and
// go with each question, until they are taken out. The file itself is kept for this tab, for the mail it may join.

import { AI_FILE_MAX_BYTES, AI_FILES_MAX, AiFile, type AiFileProblem, ai } from '@plimail/contract';
import { IconButton, IconClose } from '@plimail/ui';
import { useSyncExternalStore } from 'react';
import { api } from '../../app/api.ts';
import { uuid } from '../../app/uuid.ts';
import { formatSize } from '../compose/draft.ts';
import { pastedName, safeFilename } from '../compose/files.ts';
import { IconPaperclip } from '../compose/icons.tsx';
import s from './Ai.module.css';
import type { ChatMessage } from './chat.ts';
import { ta } from './strings.ts';

const f = ta.files;

export type GivenFile = {
  key: string;
  file: File;
  /** What the server read of it; undefined while it does. */
  read?: AiFile;
  /** It never reached the server: why. */
  failed?: 'too_large' | 'full' | 'failed';
};

let given: readonly GivenFile[] = [];
/** The files of this tab by their id on the server, for the mail an answer may become. */
const kept = new Map<string, File>();
const listeners = new Set<() => void>();
const set = (next: readonly GivenFile[]) => {
  given = next;
  for (const l of listeners) l();
};
const patch = (key: string, change: Partial<GivenFile>) =>
  set(given.map((x) => (x.key === key ? { ...x, ...change } : x)));

export const useGivenFiles = () =>
  useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => given,
  );

export const fileOf = (id: string): File | undefined => kept.get(id);

/** What goes with the next question: every file the server has, also the one it could not read, which it says. */
export const filesToSend = (): Pick<ChatMessage, 'files'> => {
  const files = given.flatMap((x) =>
    x.read ? [{ id: x.read.id, name: x.read.name, size: x.read.size }] : [],
  );
  return files.length ? { files } : {};
};

async function send(x: GivenFile): Promise<void> {
  if (x.file.size > AI_FILE_MAX_BYTES) return patch(x.key, { failed: 'too_large' });
  try {
    const res = await fetch(ai.uploadFile.path, {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        Accept: 'application/json',
        'Content-Type': x.file.type || 'application/octet-stream',
        'X-Filename': encodeURIComponent(safeFilename(x.file.name)),
        'X-Requested-With': 'Plimail',
      },
      body: x.file,
    });
    const json: unknown = await res.json();
    if (res.status === 413) {
      const full = (json as { code?: unknown }).code === 'attachment_storage_full';
      return patch(x.key, { failed: full ? 'full' : 'too_large' });
    }
    const read = AiFile.parse(json);
    if (!given.some((g) => g.key === x.key)) return forget(read.id);
    kept.set(read.id, x.file);
    patch(x.key, { read });
  } catch {
    patch(x.key, { failed: 'failed' });
  }
}

const forget = (id: string) => {
  kept.delete(id);
  // It is gone from the server within a day whatever happens here.
  void api.call(ai.deleteFile, { params: { id } }).catch(() => {});
};

/** Up to AI_FILES_MAX at once: the others are left out, and the caller says so. */
export function addFiles(list: readonly File[]): boolean {
  const room = AI_FILES_MAX - given.length;
  const added = list.slice(0, Math.max(0, room)).map((file) => ({ key: uuid(), file }));
  set([...given, ...added]);
  for (const x of added) void send(x);
  return list.length <= room;
}

/** A pasted image has no name of its own. */
export const pastedFiles = (data: DataTransfer | null): File[] =>
  [...(data?.files ?? [])].map((x) =>
    x.type.startsWith('image/') ? new File([x], pastedName(x.type, new Date()), { type: x.type }) : x,
  );

/** Taken out of the context; deleted from the server too, unless a question already went with it. */
export function removeFile(key: string, asked: readonly ChatMessage[]): void {
  const x = given.find((g) => g.key === key);
  set(given.filter((g) => g.key !== key));
  const id = x?.read?.id;
  if (id && !asked.some((m) => m.files?.some((q) => q.id === id))) forget(id);
}

/** A new conversation starts without files. */
export const clearFiles = () => set([]);

const stateOf = (x: GivenFile): string => {
  if (x.failed) return f.failed[x.failed];
  if (!x.read) return f.reading;
  if (x.read.problem) return f.problems[x.read.problem satisfies AiFileProblem];
  const { pages, truncated } = x.read;
  return [formatSize(x.file.size), pages ? f.pages(pages) : '', truncated ? f.truncated : '']
    .filter(Boolean)
    .join(', ');
};

export function FileChips({
  files,
  onRemove,
}: {
  files: readonly GivenFile[];
  onRemove: (key: string) => void;
}) {
  if (!files.length) return null;
  return (
    <ul className={s.files} aria-label={f.label}>
      {files.map((x) => (
        <li key={x.key} className={s.context} data-problem={x.failed || x.read?.problem ? '' : undefined}>
          <IconPaperclip />
          <span className={s.contextText}>
            <span className={s.contextTitle}>{x.file.name}</span>
            <span className={s.contextSub} role="status">
              {stateOf(x)}
            </span>
          </span>
          <IconButton
            size="sm"
            aria-label={ta.about.remove(x.file.name)}
            icon={<IconClose size="sm" />}
            onPress={() => onRemove(x.key)}
          />
        </li>
      ))}
    </ul>
  );
}
