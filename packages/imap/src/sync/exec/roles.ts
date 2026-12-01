// Which folder plays which part (SPEC rule 49). Deleting from Trash or Drafts expunges for good,
// so a name only counts at the top level: "Clients/Drafts" or "Blog drafts" must never match.

export type FolderEntry = {
  path: string;
  name: string;
  delimiter: string | null;
  /** As the IMAP library reports it, stored raw: `\Sent`, `\Trash`, `\Junk`, ... */
  specialUse: string | null;
  noSelect: boolean;
};

export type FolderRole = 'trash' | 'sent' | 'drafts' | 'spam' | 'archive';

export type FolderRoles = Record<FolderRole, string | null>;

/** The user's choices, `email_accounts.folder_mappings`. */
export type FolderMappings = Partial<Record<FolderRole, string | null>>;

const TRASH_NAMES = new Set(['trash', 'deleted', 'deleted items', 'deleted messages']);
const DRAFTS_NAMES = new Set(['drafts', 'draft']);
const SPAM_NAME = /spam|junk|bulk|indesiderata|spamverdacht|courrier ind|posta indesiderata/;

/** `Drafts` or `INBOX.Drafts` (servers that keep everything under INBOX), never deeper. */
export function isTopLevel(f: Pick<FolderEntry, 'path' | 'name' | 'delimiter'>): boolean {
  if (f.path === f.name) return true;
  return f.delimiter !== null && f.path === `INBOX${f.delimiter}${f.name}`;
}

const lower = (s: string): string => s.toLowerCase();

export function resolveFolderRoles(
  folders: readonly FolderEntry[],
  mappings: FolderMappings = {},
): FolderRoles {
  const selectable = folders.filter((f) => !f.noSelect);
  const byUse = (use: string): FolderEntry | undefined =>
    selectable.find((f) => f.specialUse !== null && lower(f.specialUse) === lower(use));
  const byName = (test: (f: FolderEntry) => boolean): FolderEntry | undefined => selectable.find(test);
  const mapped = (role: FolderRole): string | null => {
    const path = mappings[role];
    return typeof path === 'string' && selectable.some((f) => f.path === path) ? path : null;
  };
  const pick = (role: FolderRole, ...candidates: Array<() => FolderEntry | undefined>): string | null => {
    const m = mapped(role);
    if (m) return m;
    for (const c of candidates) {
      const f = c();
      if (f) return f.path;
    }
    return null;
  };

  return {
    trash: pick(
      'trash',
      () => byUse('\\Trash'),
      () => byName((f) => TRASH_NAMES.has(lower(f.name)) && isTopLevel(f)),
    ),
    drafts: pick(
      'drafts',
      () => byUse('\\Drafts'),
      () => byName((f) => DRAFTS_NAMES.has(lower(f.name)) && isTopLevel(f)),
    ),
    spam: pick(
      'spam',
      () => byUse('\\Junk'),
      () => byName((f) => SPAM_NAME.test(lower(f.name))),
    ),
    sent: pick('sent', () => byUse('\\Sent')),
    archive: pick(
      'archive',
      () => byUse('\\Archive'),
      () => byName((f) => lower(f.name).includes('archive')),
      () => byUse('\\All'),
    ),
  };
}

/** Reads `folder_mappings` defensively: it is user-edited JSON. */
export function parseFolderMappings(value: unknown): FolderMappings {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {};
  const out: FolderMappings = {};
  for (const role of ['trash', 'sent', 'drafts', 'spam', 'archive'] as const) {
    const v = (value as Record<string, unknown>)[role];
    if (typeof v === 'string' && v !== '') out[role] = v;
  }
  return out;
}
