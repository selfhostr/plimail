import type { ImapFlow } from 'imapflow';
import { withDestructiveLock } from './expunge.ts';
import { ActionError, chunk, sleep, uidSet, type WithClient } from './types.ts';

function isAlreadyExists(error: unknown): boolean {
  const e = error as { serverResponseCode?: string; responseText?: string; message?: string } | null;
  return (
    e?.serverResponseCode === 'ALREADYEXISTS' ||
    /already ?exists?/i.test(`${e?.responseText ?? ''} ${e?.message ?? ''}`)
  );
}

/** The real server path of an existing folder: an exact match wins over a case-insensitive one. */
async function resolveExisting(client: ImapFlow, path: string): Promise<string> {
  const all = await client.list();
  const exact = all.find((m) => m.path === path);
  if (exact) return exact.path;
  return all.find((m) => m.path.toLowerCase() === path.toLowerCase())?.path ?? path;
}

const isInbox = (path: string): boolean => path.toLowerCase() === 'inbox';

/** A segment that is empty or holds the delimiter would create another folder than the one asked for. */
function checkSegments(segments: readonly string[], delimiter: string | null | undefined): void {
  for (const segment of segments) {
    if (segment === '' || [...segment].some((c) => c.charCodeAt(0) < 0x20 || c.charCodeAt(0) === 0x7f))
      throw new ActionError('bad_name', 'folder name is empty or holds a control character');
    if (delimiter && segment.includes(delimiter))
      throw new ActionError('bad_name', `folder name segment holds the hierarchy delimiter "${delimiter}"`);
  }
}

export type EnsureFolderResult = { path: string; created: boolean };

/**
 * CREATE, idempotently, and report the path the server really uses. A nested name is sent as segments so the
 * hierarchy delimiter is the server's own; a server with no hierarchy refuses it loudly.
 */
export async function ensureFolder(
  withClient: WithClient,
  accountId: string,
  name: string | string[],
): Promise<EnsureFolderResult> {
  return withClient(accountId, async (client) => {
    const segments = Array.isArray(name) ? name : [name];
    const delimiter = (await client.list())[0]?.delimiter || null;
    return createSegments(client, segments, delimiter);
  });
}

/**
 * CREATE of a whole path as the API names it: `/` and the server's own delimiter both separate levels,
 * and the levels go to the server joined with its delimiter. "INBOX/Projects" lands at INBOX.Projects on
 * a server whose delimiter is ".", and a parent the server lists as INBOX.Work keeps its levels. This is
 * how the old backend built the path of a new folder (split on "/", joined by the server's delimiter).
 */
export async function ensureFolderPath(
  withClient: WithClient,
  accountId: string,
  path: string,
): Promise<EnsureFolderResult> {
  return withClient(accountId, async (client) => {
    const delimiter = (await client.list())[0]?.delimiter || null;
    const segments = path.split('/').flatMap((s) => (delimiter ? s.split(delimiter) : [s]));
    return createSegments(client, segments, delimiter);
  });
}

async function createSegments(
  client: ImapFlow,
  segments: string[],
  delimiter: string | null,
): Promise<EnsureFolderResult> {
  if (segments.length === 0) throw new ActionError('bad_name', 'folder name is empty');
  if (segments.length > 1 && !delimiter)
    throw new ActionError('no_hierarchy', 'server does not support folder hierarchy');
  checkSegments(segments, delimiter);
  try {
    const res = await client.mailboxCreate(segments);
    return { path: res.path, created: res.created };
  } catch (error) {
    if (!isAlreadyExists(error)) throw error;
    return { path: await resolveExisting(client, segments.join(delimiter ?? '')), created: false };
  }
}

export async function renameFolder(
  withClient: WithClient,
  accountId: string,
  from: string,
  to: string,
): Promise<string> {
  // RFC 3501 lets RENAME INBOX move its mail away: never from here, and never onto the name INBOX
  if (from === '' || to === '' || isInbox(from) || isInbox(to))
    throw new ActionError('bad_name', 'INBOX and empty names cannot be renamed');
  return withClient(accountId, async (client) => {
    // Checked against the server's own list, not the cached rows: a rename also moves a folder under
    // another parent, and both mistakes below would rewrite the user's hierarchy.
    const listed = await client.list();
    const source = listed.find((m) => m.path === from);
    const delimiter = source?.delimiter || listed[0]?.delimiter || '';
    if (delimiter && to.startsWith(`${from}${delimiter}`))
      throw new ActionError('into_itself', 'a folder cannot be moved into itself or one of its subfolders');
    if (listed.some((m) => m.path === to))
      throw new ActionError('exists', `a folder named ${to} already exists`);
    return (await client.mailboxRename(from, to)).newPath;
  });
}

export async function deleteFolder(withClient: WithClient, accountId: string, path: string): Promise<void> {
  if (path === '' || isInbox(path)) throw new ActionError('bad_name', 'INBOX cannot be deleted');
  await withClient(accountId, async (client) => {
    await client.mailboxDelete(path);
  });
}

/** Deletes every message of a folder, 500 at a time, each chunk confirmed with one retry. */
export async function emptyFolder(withClient: WithClient, accountId: string, path: string): Promise<number> {
  return withClient(accountId, async (client) => {
    const lock = await client.getMailboxLock(path);
    try {
      const all = await client.search({ all: true }, { uid: true });
      if (!Array.isArray(all)) throw new ActionError('search_failed', `could not list ${path}`);
      let done = 0;
      // Same per-folder order as every other expunge of this process: none may interleave with this one.
      await withDestructiveLock({ accountId, folder: path }, async () => {
        for (const part of chunk(all, 500)) {
          let ok = await client.messageDelete(uidSet(part), { uid: true }).catch(() => false);
          if (!ok) {
            await sleep(500);
            ok = await client.messageDelete(uidSet(part), { uid: true }).catch(() => false);
          }
          if (!ok)
            throw new ActionError(
              'chunk_unconfirmed',
              `emptied ${done} of ${all.length} messages of ${path}`,
            );
          done += part.length;
        }
      });
      return done;
    } finally {
      lock.release();
    }
  });
}
