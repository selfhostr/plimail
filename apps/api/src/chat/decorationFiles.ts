// The images of the decorations are not part of the code or of the Docker image (their licence does not allow
// republishing them): the operator puts them in a folder of the server, `PLIMAIL_DECORATIONS_DIR` (default
// `/data/decorations`), two files per decoration, `<id>.webp` (480 px) and `<id>-small.webp` (lists). A decoration
// with a missing file does not exist for the server: it is not listed, not worn, not shown; no folder, no feature.
// Two more files are optional, `<id>-anim.webp` and `<id>-anim-small.webp`, the same images animated: without both, the
// decoration is a still one.
// The names come from the fixed list of the contract, never from a client.
import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { CHAT_DECORATIONS, type ChatDecorationId, type ChatDecorationsFeature } from '@plimail/contract';

const DEFAULT_DIR = '/data/decorations';
/// An image larger than this is not one of ours.
const MAX_BYTES = 2 * 1024 * 1024;
const REFRESH_MS = 30_000;

type Scan = {
  at: number;
  ids: ReadonlySet<ChatDecorationId>;
  animated: ReadonlySet<ChatDecorationId>;
  version: string;
};
let dir: string | undefined;
let scan: Scan | null = null;

/** Tests: use another folder (undefined: the environment's). */
export function setDecorationsDir(path: string | undefined): void {
  dir = path;
  scan = null;
}

const folder = (): string => dir ?? (process.env.PLIMAIL_DECORATIONS_DIR || DEFAULT_DIR);

function sizeOf(path: string): number {
  try {
    const st = statSync(path);
    return st.isFile() && st.size > 0 && st.size <= MAX_BYTES ? st.mtimeMs + st.size : 0;
  } catch {
    return 0;
  }
}

function current(now = Date.now()): Scan {
  if (scan && now - scan.at < REFRESH_MS) return scan;
  const ids: ChatDecorationId[] = [];
  const animated: ChatDecorationId[] = [];
  const hash = createHash('sha256');
  for (const id of CHAT_DECORATIONS) {
    const big = sizeOf(join(folder(), `${id}.webp`));
    const small = sizeOf(join(folder(), `${id}-small.webp`));
    if (!big || !small) continue;
    ids.push(id);
    hash.update(`${id}:${big}:${small};`);
    const bigAnim = sizeOf(join(folder(), `${id}-anim.webp`));
    const smallAnim = sizeOf(join(folder(), `${id}-anim-small.webp`));
    if (!bigAnim || !smallAnim) continue;
    animated.push(id);
    hash.update(`${id}-anim:${bigAnim}:${smallAnim};`);
  }
  scan = {
    at: now,
    ids: new Set(ids),
    animated: new Set(animated),
    version: hash.digest('base64url').slice(0, 10),
  };
  return scan;
}

/** The decorations whose two images are on the server. */
export const availableIds = (): ReadonlySet<ChatDecorationId> => current().ids;

/** What chat.me says: null when the server has no decoration. */
export function decorationsFeature(): ChatDecorationsFeature | null {
  const s = current();
  if (s.ids.size === 0) return null;
  return {
    version: s.version,
    available: CHAT_DECORATIONS.filter((id) => s.ids.has(id)),
    ...(s.animated.size > 0 && { animated: CHAT_DECORATIONS.filter((id) => s.animated.has(id)) }),
  };
}

/** The bytes of `<id>[-anim][-small].webp` (a name already checked against the contract), null when absent. */
export function imageFile(id: ChatDecorationId, small: boolean, anim: boolean): Uint8Array | null {
  if (!(anim ? current().animated : current().ids).has(id)) return null;
  try {
    return readFileSync(join(folder(), `${id}${anim ? '-anim' : ''}${small ? '-small' : ''}.webp`));
  } catch {
    return null;
  }
}
