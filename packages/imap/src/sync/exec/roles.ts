// Which folder plays which part (SPEC rule 49). Deleting from Trash or Drafts expunges for good,
// so a name only counts at the top level: "Clients/Drafts" or "Blog drafts" must never match.
// Names are compared whole, folded for case and accents ("Envoyés" = "ENVOYES"), never by substring.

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

const TRASH_NAMES = new Set([
  'trash',
  'bin',
  'deleted',
  'deleted items',
  'deleted messages',
  'corbeille',
  'elements supprimes',
  'papierkorb',
  'geloschte elemente',
  'geloschte objekte',
  'papelera',
  'elementos eliminados',
  'cestino',
  'posta eliminata',
  'elementi eliminati',
  'prullenbak',
  'verwijderde items',
  'lixeira',
  'itens excluidos',
]);
const DRAFTS_NAMES = new Set([
  'drafts',
  'draft',
  'brouillons',
  'entwurfe',
  'borradores',
  'bozze',
  'concepten',
  'rascunhos',
]);
const SENT_NAMES = new Set([
  'sent',
  'sent items',
  'sent mail',
  'sent messages',
  'envoyes',
  'elements envoyes',
  'messages envoyes',
  'gesendet',
  'gesendete elemente',
  'gesendete objekte',
  'enviados',
  'elementos enviados',
  'inviati',
  'posta inviata',
  'verzonden',
  'verzonden items',
  'itens enviados',
]);
const SPAM_NAME =
  /spam|junk|bulk|indesiderata|spamverdacht|courrier ind|posta indesiderata|pourriel|correo no deseado/;

/** Gmail keeps its system folders under one of these; nothing else is a container of system folders. */
const GMAIL_CONTAINERS = new Set(['[gmail]', '[google mail]']);

/**
 * `Drafts`, `INBOX.Drafts` (servers that keep everything under INBOX) or `[Gmail]/Drafts`, never deeper. A server
 * with no hierarchy (NIL delimiter) has nothing but top-level folders.
 */
export function isTopLevel(f: Pick<FolderEntry, 'path' | 'name' | 'delimiter'>): boolean {
  if (f.path === f.name) return true;
  if (f.delimiter === null || !f.path.endsWith(`${f.delimiter}${f.name}`)) return false;
  const parent = f.path.slice(0, f.path.length - f.name.length - f.delimiter.length);
  return parent === 'INBOX' || GMAIL_CONTAINERS.has(parent.toLowerCase());
}

const lower = (s: string): string => s.toLowerCase();

/** Case and accents folded, NFC or NFD alike: `Envoyés`, `ENVOYÉS` and `Envoye\u0301s` are one name. */
export function foldName(s: string): string {
  return s.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

export function resolveFolderRoles(
  folders: readonly FolderEntry[],
  mappings: FolderMappings = {},
): FolderRoles {
  const selectable = folders.filter((f) => !f.noSelect);
  const byUse = (use: string): FolderEntry | undefined =>
    selectable.find((f) => f.specialUse !== null && lower(f.specialUse) === lower(use));
  const byName = (test: (f: FolderEntry) => boolean): FolderEntry | undefined => selectable.find(test);
  // Two folders that both look like Trash: guessing one could expunge from the wrong place. The user maps it.
  const only = (test: (f: FolderEntry) => boolean): FolderEntry | undefined => {
    const hits = selectable.filter(test);
    return hits.length === 1 ? hits[0] : undefined;
  };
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
      () => only((f) => TRASH_NAMES.has(foldName(f.name)) && isTopLevel(f)),
    ),
    drafts: pick(
      'drafts',
      () => byUse('\\Drafts'),
      () => only((f) => DRAFTS_NAMES.has(foldName(f.name)) && isTopLevel(f)),
    ),
    spam: pick(
      'spam',
      () => byUse('\\Junk'),
      () => byName((f) => SPAM_NAME.test(lower(f.name))),
    ),
    sent: pick(
      'sent',
      () => byUse('\\Sent'),
      () => only((f) => SENT_NAMES.has(foldName(f.name)) && isTopLevel(f)),
    ),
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
