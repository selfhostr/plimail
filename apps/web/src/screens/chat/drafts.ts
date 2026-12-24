// What is typed in the Messagerie and not sent. The server never has it: it lives as long as the page, whichever
// conversation is shown. A sign-out asks before it is lost; a session that died keeps it for the next sign-in of the
// same user (app/leave.ts). While the user looks elsewhere there is a copy of the texts in this browser too: this tab
// may be too slow to answer the one that signs them out, or be thrown away by the browser to save memory.
import { chatDraftsKey, chatDraftsKeys } from '../../app/storedKeys.ts';
import { onAway, registerUnsaved, TAB } from '../../app/unsaved.ts';

/** The text of each conversation, and the title of a post being written, kept the same way. */
export const drafts = new Map<string, string>();
export const titleDrafts = new Map<string, string>();

/** `left`: its session died. Without it, it is the copy of a tab that may still be open. */
type Copy = { at?: number; left?: true; texts?: [string, string][]; titles?: [string, string][] };

const written = (m: Map<string, string>) => [...m].filter(([, text]) => text.trim() !== '');
const hasText = () => written(drafts).length + written(titleDrafts).length > 0;

/** The composers on screen: how many files, or a voice message, each holds that were not sent. */
const files = new Set<() => number>();
const hasFiles = () => [...files].some((count) => count() > 0);

export function holdFiles(count: () => number): () => void {
  files.add(count);
  return () => {
    files.delete(count);
  };
}

function write(user: string, left: boolean): boolean {
  try {
    const copy: Copy = { at: Date.now(), texts: written(drafts), titles: written(titleDrafts) };
    localStorage.setItem(chatDraftsKey(user, TAB), JSON.stringify(left ? { ...copy, left } : copy));
    return true;
  } catch {
    // Storage full or blocked.
    return false;
  }
}

let owner: string | null = null;
let kept = false;

registerUnsaved({
  atRisk: () => hasText() || hasFiles(),
  keep: (user) => {
    kept = !hasText() || write(user, true);
    // A file cannot wait here: it is said to be lost.
    return kept && !hasFiles();
  },
});

function drop() {
  if (owner === null || kept) return;
  try {
    localStorage.removeItem(chatDraftsKey(owner, TAB));
  } catch {}
}
onAway(() => {
  if (owner === null || kept) return;
  if (hasText()) write(owner, false);
  else drop();
}, drop);

function take(key: string) {
  try {
    const copy = JSON.parse(localStorage.getItem(key) ?? '{}') as Copy;
    localStorage.removeItem(key);
    for (const [id, text] of copy.texts ?? []) if (!drafts.get(id)) drafts.set(id, text);
    for (const [id, title] of copy.titles ?? []) if (!titleDrafts.get(id)) titleDrafts.set(id, title);
  } catch {
    // Not readable: there is nothing to take back.
  }
}

function copyAt(key: string): Copy {
  try {
    return (JSON.parse(localStorage.getItem(key) ?? '{}') ?? {}) as Copy;
  } catch {
    return {};
  }
}

const lockOf = (tab: string) => `plimail.chat.${tab}`;

/** Takes back what a dead session kept, once: from then on this page holds it. */
export function takeKept(user: string | undefined): void {
  if (!user) return;
  if (owner === null) void navigator.locks?.request(lockOf(TAB), () => new Promise(() => {})).catch(() => {});
  owner = user;
  kept = false;
  for (const key of chatDraftsKeys(user)) if (copyAt(key).left) take(key);
}

/** And what a tab the browser threw away had written down. Known only where tabs can hold a lock. */
export async function takeOrphans(user: string | undefined): Promise<void> {
  if (!user || !navigator.locks) return;
  const { held = [] } = await navigator.locks.query();
  const open = new Set([lockOf(TAB), ...held.map((l) => l.name ?? '')]);
  for (const key of chatDraftsKeys(user)) if (!open.has(lockOf(key.split('.').at(-1) ?? ''))) take(key);
}
