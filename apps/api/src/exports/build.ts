// The archive of "export everything" (specs/api/exports.md). Reads the signed-in user's rows only and writes
// them as plain files in the container of the admin backup (backup/archive.ts: a gzip-compressed tar).
// Every column is named: a column added to a table later is not exported until someone decides it should
// be, so a new secret cannot slip in. Nothing here reads a password, a token, a key or a hash.
import { generateVCard } from '@plimail/calendar';
import type { ExportScope } from '@plimail/contract';
import type { Database } from '@plimail/core';
import type { z } from 'zod';
import { exportBook } from '../addressBooks/vcf.ts';
import { packArchive } from '../backup/archive.ts';
import { mergeIcs } from '../calendar/shares.ts';

type Scope = z.infer<typeof ExportScope>;

/** Raw bytes an archive may hold before compression, and the compressed size it may have. */
export const MAX_UNPACKED_BYTES = 128 * 1024 * 1024;
export const MAX_ARCHIVE_BYTES = 64 * 1024 * 1024;

/** A refusal whose message is safe to show the user. */
export class ExportTooLarge extends Error {}

const README = [
  'Plimail export',
  '',
  'Your mail is not in this archive: it stays on your mail provider, which is its only copy that matters.',
  'Use the per-folder .mbox export in Plimail or any IMAP client to keep a copy of your messages.',
  'Tasks are not in it either: they live on your CalDAV server.',
  'No password, token, key or secret is in this archive, so after a restore you sign in to your accounts again.',
  '',
].join('\n');

const json = (v: unknown): Buffer => Buffer.from(`${JSON.stringify(v, null, 2)}\n`, 'utf8');

/** A preference key that looks like a credential is left out, whatever the client stored under it. */
const SECRETISH = /secret|token|pass(word|phrase)?|private|credential|api.?key/i;

/** `work calendar` → `work-calendar`; archive paths are lower-case ASCII. */
export function slug(name: string, fallback: string): string {
  const s = name
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return s || fallback;
}

type Entry = { path: string; data: Buffer };

export type BuildOptions = {
  userId: string;
  scopes: readonly Scope[];
  now: Date;
  progress?: (percent: number) => void;
  /** Aborted at shutdown: the build stops at its next step and throws the signal's reason. */
  signal?: AbortSignal;
};

export async function buildExport(
  db: Database,
  opts: BuildOptions,
): Promise<{ archive: Buffer; size: number }> {
  const { userId } = opts;
  const scopes = new Set(opts.scopes);
  const entries: Entry[] = [];
  const counts: Record<string, number> = {};
  let unpacked = 0;
  const add = (path: string, data: Buffer) => {
    unpacked += data.length;
    if (unpacked > MAX_UNPACKED_BYTES) throw new ExportTooLarge('Your data is too large for one archive.');
    entries.push({ path, data });
  };
  const steps = [...scopes];
  let done = 0;
  const step = () => {
    opts.signal?.throwIfAborted();
    opts.progress?.(Math.min(95, Math.round((++done / (steps.length + 1)) * 95)));
  };
  opts.signal?.throwIfAborted();

  if (scopes.has('settings')) {
    const user = await db
      .selectFrom('users')
      .select(['username', 'display_name', 'recovery_email', 'preferences'])
      .where('id', '=', userId)
      .executeTakeFirst();
    const prefs = Object.fromEntries(
      Object.entries((user?.preferences ?? {}) as Record<string, unknown>).filter(
        ([k]) => !SECRETISH.test(k),
      ),
    );
    add(
      'settings/profile.json',
      json({ username: user?.username ?? null, displayName: user?.display_name ?? null, preferences: prefs }),
    );
    const accounts = await db
      .selectFrom('email_accounts')
      .select([
        'id',
        'name',
        'email_address',
        'color',
        'protocol',
        'imap_host',
        'imap_port',
        'imap_tls',
        'smtp_host',
        'smtp_port',
        'smtp_tls',
        'enabled',
        'sort_order',
        'sender_name',
        'signature',
        'signature_enabled',
        'signature_id',
        'include_in_unified_inbox',
        'auto_cc_addresses',
        'auto_bcc_addresses',
        'notifications_muted',
        'folder_mappings',
        'oauth_provider',
      ])
      .where('user_id', '=', userId)
      .orderBy('sort_order')
      .orderBy('created_at')
      .execute();
    const aliases = accounts.length
      ? await db
          .selectFrom('account_aliases')
          .select(['id', 'account_id', 'name', 'email', 'reply_to', 'signature', 'signature_id'])
          .where(
            'account_id',
            'in',
            accounts.map((a) => a.id),
          )
          .orderBy('created_at')
          .execute()
      : [];
    add('settings/accounts.json', json(accounts));
    add('settings/aliases.json', json(aliases));
    const signatures = await db
      .selectFrom('signatures')
      .select(['id', 'name', 'html', 'created_at', 'updated_at'])
      .where('user_id', '=', userId)
      .orderBy('created_at')
      .execute();
    add('settings/signatures.json', json(signatures));
    counts.accounts = accounts.length;
    counts.aliases = aliases.length;
    counts.signatures = signatures.length;
    step();
  }

  if (scopes.has('rules')) {
    const rules = await db
      .selectFrom('inbox_rules')
      .select([
        'id',
        'account_id',
        'name',
        'enabled',
        'stop_processing',
        'priority',
        'condition_logic',
        'conditions',
        'actions',
      ])
      .where('user_id', '=', userId)
      .orderBy('priority')
      .orderBy('created_at')
      .execute();
    const blocked = await db
      .selectFrom('block_list')
      .select(['email_address', 'created_at'])
      .where('user_id', '=', userId)
      .orderBy('created_at')
      .execute();
    add('rules/rules.json', json(rules));
    add('rules/blocked-senders.json', json(blocked));
    counts.rules = rules.length;
    counts.blockedSenders = blocked.length;
    step();
  }

  if (scopes.has('contacts')) {
    const rows = await db
      .selectFrom('contacts')
      .select([
        'uid',
        'vcard',
        'display_name',
        'first_name',
        'last_name',
        'emails',
        'phones',
        'organization',
        'notes',
      ])
      .where('user_id', '=', userId)
      .where('is_auto', '=', false)
      .orderBy('display_name')
      .orderBy('id')
      .execute();
    const cards = rows.map((r) => {
      if (r.vcard) return r.vcard.endsWith('\n') ? r.vcard : `${r.vcard}\r\n`;
      const list = (v: unknown) =>
        Array.isArray(v) ? (v as { value?: string | null; type?: string | null }[]) : [];
      return generateVCard({
        uid: r.uid,
        displayName: r.display_name,
        firstName: r.first_name,
        lastName: r.last_name,
        emails: list(r.emails),
        phones: list(r.phones),
        organization: r.organization,
        notes: r.notes,
      });
    });
    add('contacts/contacts.vcf', Buffer.from(cards.join(''), 'utf8'));
    counts.contacts = cards.length;
    const books = await db
      .withTables<{ carddav_books: { id: string; user_id: string; name: string } }>()
      .selectFrom('carddav_books')
      .select(['id', 'name'])
      .where('user_id', '=', userId)
      .orderBy('name')
      .orderBy('id')
      .execute();
    let n = 0;
    for (const book of books) {
      const { text } = await exportBook(db, userId, book);
      n += 1;
      add(
        `contacts/book-${String(n).padStart(2, '0')}-${slug(book.name, 'book')}.vcf`,
        Buffer.from(text, 'utf8'),
      );
    }
    counts.addressBooks = books.length;
    step();
  }

  if (scopes.has('calendar')) {
    const calendars = await db
      .selectFrom('calendars')
      .select(['id', 'name', 'display_name'])
      .where('user_id', '=', userId)
      .where('ignored', '=', false)
      .orderBy('name')
      .orderBy('id')
      .execute();
    let n = 0;
    let events = 0;
    for (const cal of calendars) {
      const rows = await db
        .selectFrom('calendar_events')
        .select('ical')
        .where('calendar_id', '=', cal.id)
        .orderBy('range_start')
        .orderBy('id')
        .execute();
      const name = cal.display_name || cal.name || 'calendar';
      n += 1;
      events += rows.length;
      add(
        `calendars/${String(n).padStart(2, '0')}-${slug(name, 'calendar')}.ics`,
        Buffer.from(
          await mergeIcs(
            name,
            rows.map((r) => r.ical),
            { owner: true },
          ),
          'utf8',
        ),
      );
    }
    counts.calendars = calendars.length;
    counts.events = events;
    step();
  }

  add(
    'manifest.json',
    json({
      format: 'plimail-export',
      version: 1,
      createdAt: opts.now.toISOString(),
      scopes: [...scopes].sort(),
      counts,
      mail: 'not included: messages stay on the IMAP server',
    }),
  );
  add('readme.txt', Buffer.from(README, 'utf8'));
  opts.signal?.throwIfAborted();
  const archive = await packArchive(entries, opts.now.getTime());
  if (archive.length > MAX_ARCHIVE_BYTES) throw new ExportTooLarge('Your data is too large for one archive.');
  return { archive, size: archive.length };
}
