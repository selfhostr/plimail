// Reads, checks and restores a `plimail-backup` archive (specs/api/admin.md#adminbackuprestore). Every
// check runs before the first write: the archive, each checksum, the passphrase, the manifest's MAC, each
// sealed secret and each record, the streamed ones of the team chat too. The write is one transaction: everything or
// nothing.
import { BACKUP_FORMAT, BackupEnvelope, BackupManifest, BackupRecord } from '@plimail/contract';
import { type Database, encrypt, encryptBytes } from '@plimail/core';
import { PURPOSE as SCHEDULED_PURPOSE } from '@plimail/smtp';
import { type RawBuilder, sql } from 'kysely';
import type { z } from 'zod';
import { BACKFILL_KEY } from '../mail/inlineImagesBackfill.ts';
import {
  type ArchiveLimits,
  BackupFileError,
  DEFAULT_ARCHIVE_LIMITS,
  sha256Hex,
  unpackArchive,
} from './archive.ts';
import { CHAT_ENTRY_MAX_BYTES, chatFilesSize, isChatEntry, readChat, type StreamedItem } from './chat.ts';
import {
  type BackupKeys,
  checkPassphrase,
  deriveKeys,
  type Kdf,
  macMatches,
  openArchive,
  SEAL_BYTES,
  type Sealed,
  unseal,
} from './crypto.ts';
import {
  ARCHIVE_FILE,
  BACKUP_LOCK_KEY,
  BackupJobBusy,
  FILE_MAX_BYTES,
  LINE_MAX_BYTES,
  RESTORED_MARKER,
  SECRETS_FILE,
  type SecretValue,
  SYSTEM_EMAIL_KEY,
  type Warning,
} from './export.ts';
import {
  bringPrivateBack,
  type PrivateChats,
  type PrivateConversation,
  privateConversations,
  putPrivateAside,
} from './privateChat.ts';
import { readStaged, type StagedFile } from './stage.ts';
import { readEntries } from './stream.ts';
import {
  type ColumnSpec,
  type ColumnTypes,
  columnTypes,
  DROP_ROW,
  ENTITIES,
  RECORD_BY_KIND,
  RECORDS,
  type RecordSpec,
  type Row,
  SETUP_RECORDS,
  SHARED_KIND,
} from './tables.ts';

type Manifest = z.output<typeof BackupManifest>;

export type ParsedBackup = {
  manifest: Manifest;
  /** sha256 of the uploaded bytes: part of the plan hash. */
  fileSha256: string;
  records: Map<string, Row[]>;
  files: Map<string, Buffer>;
  secrets: Map<string, SecretValue>;
  /** The manifest's `includesSecrets`: false forces every secret field to its "without" value. */
  includesSecrets: boolean;
  /** False for a file of format 1: everything but its secrets can be read without the passphrase. */
  encrypted: boolean;
  counts: Record<string, number>;
  /** The messages of the team chat and what hangs from them, read from the file as they are asked for; null in a file
   * from before the team chat was in backups. */
  chat: {
    files: boolean;
    /** False, without secrets: only the shared conversations are in it, their messages numbered from 1. */
    private: boolean;
    read(db: Database): AsyncGenerator<StreamedItem, unknown, undefined>;
  } | null;
};

const tampered = (what: string) =>
  new BackupFileError('tampered', `${what} does not match its checksum: the backup was changed or damaged.`);

type OpenedKeys = { backupId: string; kdf: Kdf; keys: BackupKeys };

/** The keys of a passphrase, or the refusal of a missing or a wrong one. */
async function openKeys(
  passphrase: string | undefined,
  backupId: string,
  kdf: Kdf,
  check: Sealed,
): Promise<BackupKeys> {
  if (!passphrase) {
    throw new BackupFileError('passphrase_required', 'Enter the passphrase of this backup.');
  }
  const keys = await deriveKeys(passphrase, kdf);
  if (!checkPassphrase(keys, backupId, check)) {
    throw new BackupFileError('wrong_passphrase', 'The passphrase is wrong.');
  }
  return keys;
}

/** The archive of the records inside a file (of format 2, or the first two entries of format 3), and the keys that opened it. */
export async function openEnvelope(
  entries: Map<string, Buffer>,
  raw: unknown,
  passphrase: string | undefined,
): Promise<{ archive: Buffer; opened: OpenedKeys }> {
  const parsed = BackupEnvelope.safeParse(raw);
  if (!parsed.success) throw new BackupFileError('invalid_backup', 'The backup manifest is not valid.');
  const { backupId, encryption } = parsed.data;
  const sealed = entries.get(ARCHIVE_FILE);
  if (encryption.file !== ARCHIVE_FILE || !sealed || entries.size !== 2) {
    throw new BackupFileError('invalid_backup', 'The backup does not hold the files its manifest names.');
  }
  const keys = await openKeys(passphrase, backupId, encryption.kdf, encryption.check);
  const archive = openArchive(keys, backupId, sealed);
  if (!archive) throw new BackupFileError('tampered', 'The backup does not open: it was changed or damaged.');
  return { archive, opened: { backupId, kdf: encryption.kdf, keys } };
}

const ENVELOPE_MAX_BYTES = 64 * 1024;

/** The format a file says it has, from its first entry; undefined when that cannot be read. */
async function formatOf(db: Database, file: StagedFile): Promise<unknown> {
  try {
    const first = readEntries(readStaged(db, file), (p) =>
      p === 'manifest.json' ? ENVELOPE_MAX_BYTES : null,
    );
    for await (const { data } of first) return JSON.parse(data.toString('utf8')).format;
  } catch {
    // What is wrong with it is said by the reader of the older formats, which reads anything.
  }
  return undefined;
}

/**
 * Checks and decodes an uploaded backup file, waiting in the database. Throws BackupFileError for anything wrong with
 * it, the streamed part included: all of it is read here once, a part at a time.
 */
export async function openBackup(
  db: Database,
  file: StagedFile,
  passphrase: string | undefined,
  limits: ArchiveLimits = DEFAULT_ARCHIVE_LIMITS,
): Promise<ParsedBackup> {
  const format = await formatOf(db, file);
  checkFormat(format);
  if (format !== BACKUP_FORMAT) {
    const upload = Buffer.allocUnsafe(file.size);
    let at = 0;
    for await (const chunk of readStaged(db, file)) at += chunk.copy(upload, at);
    return readBackup(upload, passphrase, limits);
  }
  const entriesOf = (from: Database) =>
    readEntries(readStaged(from, file), (path) => {
      if (path === 'manifest.json') return ENVELOPE_MAX_BYTES;
      if (path === ARCHIVE_FILE) return Math.min(file.size, limits.maxUnpackedBytes + SEAL_BYTES);
      return isChatEntry(path) ? CHAT_ENTRY_MAX_BYTES : null;
    });
  const entries = entriesOf(db);
  try {
    const head = new Map<string, Buffer>();
    for (const path of ['manifest.json', ARCHIVE_FILE]) {
      const next = await entries.next();
      if (next.done || next.value.path !== path)
        throw new BackupFileError('invalid_backup', 'The backup does not hold the files its manifest names.');
      head.set(path, next.value.data);
    }
    const { archive, opened } = await openEnvelope(head, readManifest(head), passphrase);
    head.clear();
    const inner = await unpackArchive(archive, limits);
    const content = await readContent(inner, readManifest(inner), passphrase, opened);
    const { chat } = content.manifest;
    if (!chat)
      throw new BackupFileError('invalid_backup', 'The backup does not say what it holds of the team chat.');
    // Unsaid in a file of a test version, never released: it held them all.
    const withPrivate = chat.private ?? true;
    if (
      withPrivate
        ? chat.private && !content.includesSecrets
        : content.records.get('chatConversation')?.some((c) => c.kind !== SHARED_KIND)
    )
      throw new BackupFileError(
        'invalid_backup',
        'The backup holds private conversations that it should not, or does not say.',
      );
    const { keys, backupId } = opened;
    const streamed = readChat(entries, keys, backupId);
    let step = await streamed.next();
    while (!step.done) step = await streamed.next();
    return {
      ...content,
      fileSha256: file.sha256,
      encrypted: true,
      counts: { ...content.counts, ...withoutZeros(step.value) },
      chat: {
        files: chat.files,
        private: withPrivate,
        read: async function* (from) {
          const again = entriesOf(from);
          try {
            // The two entries read above.
            await again.next();
            await again.next();
            yield* readChat(again, keys, backupId);
          } finally {
            await again.return();
          }
        },
      },
    };
  } finally {
    await entries.return();
  }
}

const withoutZeros = (counts: Record<string, number>) =>
  Object.fromEntries(Object.entries(counts).filter(([, n]) => n > 0));

/**
 * Checks and decodes a backup file of format 1 or 2, held in memory: from before the team chat was in backups. Throws
 * BackupFileError for anything wrong with it.
 */
export async function readBackup(
  upload: Buffer,
  passphrase: string | undefined,
  limits?: ArchiveLimits,
): Promise<ParsedBackup> {
  const fileSha256 = sha256Hex(upload);
  const entries = await unpackArchive(upload, limits);
  const raw = readManifest(entries);
  // Format 1, made before the whole file was encrypted: the upload is the archive of the records itself.
  if (raw.format !== 2) {
    if (raw.format === BACKUP_FORMAT)
      throw new BackupFileError('invalid_backup', 'The backup file is damaged.');
    return noChat({ ...(await readContent(entries, raw, passphrase)), fileSha256, encrypted: false });
  }
  const { archive, opened } = await openEnvelope(entries, raw, passphrase);
  // The encrypted copy is done with: it would stay in memory beside the archive and its records.
  entries.clear();
  const inner = await unpackArchive(archive, limits);
  const content = await readContent(inner, readManifest(inner), passphrase, opened);
  return noChat({ ...content, fileSha256, encrypted: true });
}

/** A file of an older format never says it holds the team chat: one that does was taken out of a newer one. */
function noChat(backup: Omit<ParsedBackup, 'chat'>): ParsedBackup {
  if (backup.manifest.chat)
    throw new BackupFileError('invalid_backup', 'The team chat of the backup is missing.');
  return { ...backup, chat: null };
}

/** The manifest as parsed JSON, once it says it is a backup of a format this server reads. */
export function readManifest(entries: Map<string, Buffer>): { format?: unknown } {
  const manifestBytes = entries.get('manifest.json');
  if (!manifestBytes)
    throw new BackupFileError('invalid_backup', 'The file is not a Plimail backup (no manifest).');
  let raw: unknown;
  try {
    raw = JSON.parse(manifestBytes.toString('utf8'));
  } catch {
    throw new BackupFileError('invalid_backup', 'The backup manifest is not valid JSON.');
  }
  const head = raw as { kind?: unknown; format?: unknown };
  if (head?.kind !== 'plimail-backup') {
    throw new BackupFileError('invalid_backup', 'The file is not a Plimail backup.');
  }
  checkFormat(head.format);
  return head;
}

function checkFormat(format: unknown): void {
  if (typeof format === 'number' && format > BACKUP_FORMAT) {
    throw new BackupFileError(
      'unsupported_format',
      `This backup was made by a newer Plimail (format ${format}); this server reads format ${BACKUP_FORMAT}.`,
    );
  }
}

/** Checks and decodes the archive that holds the records (format 1). */
async function readContent(
  entries: Map<string, Buffer>,
  raw: unknown,
  passphrase: string | undefined,
  opened?: OpenedKeys,
): Promise<Omit<ParsedBackup, 'fileSha256' | 'encrypted' | 'chat'>> {
  const parsed = BackupManifest.safeParse(raw);
  if (!parsed.success) throw new BackupFileError('invalid_backup', 'The backup manifest is not valid.');
  const manifest = parsed.data;
  if (opened && opened.backupId !== manifest.backupId) {
    throw new BackupFileError('invalid_backup', 'The backup holds the archive of another one.');
  }

  // Every entry is named by the manifest, and every named entry is there with its checksum.
  const known = new Set<string>(['manifest.json']);
  for (const [entity, e] of Object.entries(manifest.entities)) {
    if (!ENTITIES.includes(entity) || e.file !== `data/${entity}.jsonl`) {
      throw new BackupFileError('invalid_backup', `The backup holds an unknown part: ${entity}.`);
    }
    const bytes = entries.get(e.file);
    if (!bytes) throw new BackupFileError('invalid_backup', `The backup has no ${e.file}.`);
    if (sha256Hex(bytes) !== e.sha256) throw tampered(e.file);
    known.add(e.file);
  }
  const files = new Map<string, Buffer>();
  for (const f of manifest.files) {
    const bytes = entries.get(f.path);
    if (!f.path.startsWith('files/') || !bytes)
      throw new BackupFileError('invalid_backup', `The backup has no ${f.path}.`);
    if (bytes.length > FILE_MAX_BYTES) throw new BackupFileError('too_large', `${f.path} is too large.`);
    if (sha256Hex(bytes) !== f.sha256) throw tampered(f.path);
    // A copy: a view would keep the whole archive in memory through the restore.
    files.set(f.path, Buffer.from(bytes));
    known.add(f.path);
  }

  // Every archive is signed with its passphrase (with or without secrets): nothing below is
  // trusted before the MAC of the manifest, which holds every checksum, matches.
  const secrets = new Map<string, SecretValue>();
  {
    const block = manifest.secrets;
    // The envelope's keys, when the archive was sealed with the same derivation: scrypt runs once.
    const same = opened && JSON.stringify(opened.kdf) === JSON.stringify(block.kdf);
    const keys = same ? opened.keys : await openKeys(passphrase, manifest.backupId, block.kdf, block.check);
    const unsigned = structuredClone(raw) as { secrets: { mac: string } };
    unsigned.secrets.mac = '';
    if (!macMatches(keys, Buffer.from(JSON.stringify(unsigned), 'utf8'), block.mac)) {
      throw new BackupFileError('tampered', 'The backup manifest was changed: its signature does not match.');
    }
    const bytes = entries.get(block.file);
    if (block.file !== SECRETS_FILE || !bytes)
      throw new BackupFileError('invalid_backup', 'The backup has no secrets file.');
    if (sha256Hex(bytes) !== block.sha256) throw tampered(block.file);
    known.add(block.file);
    if (!manifest.includesSecrets && block.count !== 0) {
      throw new BackupFileError('invalid_backup', 'The backup says it holds no secrets, yet it does.');
    }
    for (const line of lines(bytes, block.file)) {
      const rec = line as Partial<Sealed> & { id?: unknown };
      if (
        typeof rec.id !== 'string' ||
        typeof rec.iv !== 'string' ||
        typeof rec.ct !== 'string' ||
        typeof rec.tag !== 'string'
      ) {
        throw new BackupFileError('invalid_backup', 'A sealed secret of the backup is malformed.');
      }
      const clear = unseal(keys, manifest.backupId, rec.id, rec as Sealed);
      if (!clear)
        throw new BackupFileError('tampered', 'A sealed secret of the backup does not open: it was changed.');
      let value: unknown;
      try {
        value = JSON.parse(clear.toString('utf8'));
      } catch {
        value = null;
      }
      const v = value as { s?: unknown; b?: unknown } | null;
      if (!v || (typeof v.s !== 'string' && typeof v.b !== 'string')) {
        throw new BackupFileError('invalid_backup', 'A sealed secret of the backup is malformed.');
      }
      secrets.set(rec.id, v as SecretValue);
    }
    if (secrets.size !== block.count)
      throw new BackupFileError('invalid_backup', 'The backup secrets are incomplete.');
  }
  for (const path of entries.keys()) {
    if (!known.has(path))
      throw new BackupFileError('invalid_backup', `The backup holds an unexpected file: ${path}.`);
  }

  const records = new Map<string, Row[]>();
  const counts: Record<string, number> = {};
  for (const [entity, e] of Object.entries(manifest.entities)) {
    let n = 0;
    for (const line of lines(entries.get(e.file) as Buffer, e.file)) {
      const rec = BackupRecord.safeParse(line);
      if (!rec.success)
        throw new BackupFileError('invalid_backup', `A line of ${e.file} is not a backup record.`);
      const spec = RECORD_BY_KIND.get(rec.data.kind);
      if (!spec || spec.entity !== entity || spec.streamed) {
        throw new BackupFileError(
          'invalid_backup',
          `${e.file} holds an unknown record kind: ${rec.data.kind}.`,
        );
      }
      if (rec.data.v > spec.v) {
        throw new BackupFileError(
          'unsupported_format',
          `A ${spec.kind} record is newer than this server reads.`,
        );
      }
      for (const col of Object.keys(rec.data.data)) {
        if (!(col in spec.columns)) {
          throw new BackupFileError('invalid_backup', `A ${spec.kind} record has an unknown field: ${col}.`);
        }
      }
      checkSecretFields(spec, rec.data.data, manifest.includesSecrets, secrets);
      const list = records.get(spec.kind) ?? [];
      list.push(rec.data.data);
      records.set(spec.kind, list);
      counts[spec.kind] = (counts[spec.kind] ?? 0) + 1;
      n++;
    }
    if (n !== e.count)
      throw new BackupFileError('invalid_backup', `${e.file} does not hold the records its manifest counts.`);
  }
  return {
    manifest,
    records,
    files,
    secrets,
    includesSecrets: manifest.includesSecrets,
    counts,
  };
}

const isSecretRef = (v: unknown, secrets: Map<string, SecretValue>): boolean =>
  !!v &&
  typeof v === 'object' &&
  !Array.isArray(v) &&
  Object.keys(v).length === 1 &&
  typeof (v as { $secret?: unknown }).$secret === 'string' &&
  secrets.has((v as { $secret: string }).$secret);

/**
 * A secret field holds a sealed reference, null, or its "without" value: never a value in the clear, which
 * would put a chosen password hash, TOTP secret or key straight into the database. Without secrets, a
 * reference is refused and a record of a kind that needs its secret (DROP_ROW) too.
 */
function checkSecretFields(
  spec: RecordSpec,
  data: Row,
  includesSecrets: boolean,
  secrets: Map<string, SecretValue>,
): void {
  const refuse = (col: string) =>
    new BackupFileError(
      'invalid_backup',
      `A ${spec.kind} record holds a value its secret field ${col} does not accept.`,
    );
  for (const [col, raw] of Object.entries(spec.columns)) {
    const c: ColumnSpec = raw === true ? {} : raw;
    if (!c.secret) continue;
    const v = data[col];
    if (includesSecrets && isSecretRef(v, secrets)) continue;
    if (c.without === DROP_ROW) {
      if (!includesSecrets) throw refuse(col);
      if (v === null || v === undefined) continue;
      throw refuse(col);
    }
    if (v === null || v === undefined || v === (c.without ?? null)) continue;
    throw refuse(col);
  }
  if (spec.kind === 'systemSetting' && data.key === SYSTEM_EMAIL_KEY) {
    const cfg = data.value;
    if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) throw refuse('value');
    const pass = (cfg as { pass?: unknown }).pass;
    if (!(pass === null || pass === undefined || (includesSecrets && isSecretRef(pass, secrets)))) {
      throw refuse('value.pass');
    }
  }
}

/**
 * What a record restores as, whatever it says. Without secrets: no two-factor without a secret, no single
 * sign-on provider enabled without its client secret. A scheduled message always comes back paused: since the
 * backup it may have been sent or deleted, here or on the server the backup comes from, and nothing in the
 * backup tells. Its owner decides, after a confirmation (send/scheduled.ts, `confirm_restored`).
 */
const PASSWORDS_OFF = 'internal_auth_disabled';

function normalized(r: RecordSpec, row: Row, includesSecrets: boolean, after: bigint): Row {
  if (r.kind === 'user' && !row.totp_secret) return { ...row, totp_enabled: false };
  if (r.kind === 'oidcProvider' && !includesSecrets) return { ...row, enabled: false };
  // There is no single sign-on to take over from passwords: without them nobody could sign in (routes/adminSettings.ts).
  if (r.kind === 'systemSetting' && row.key === PASSWORDS_OFF) return { ...row, value: 'false' };
  if (r.kind === 'scheduledMessage')
    return { ...row, status: 'paused', pause_reason: 'restored', status_before: null };
  // Its token is not in the backup, and no hash is ever this text: off, until it is given a new one.
  if (r.kind === 'chatBot' && !row.token_hash)
    return { ...row, token_hash: `none:${String(row.id)}`, enabled: false };
  // The webhooks are not in the backup: the message keeps its name.
  if (r.kind === 'chatMessage' && !includesSecrets) {
    return { ...row, webhook_id: null, seq: String(BigInt(String(row.seq)) + after) };
  }
  // 0: nothing read yet.
  if (r.kind === 'chatConversationMember' && after > 0n) {
    const moved = { ...row };
    for (const mark of ['last_read_seq', 'cleared_seq'])
      if (/^[1-9]\d*$/.test(String(row[mark]))) moved[mark] = String(BigInt(String(row[mark])) + after);
    return moved;
  }
  return row;
}

function* lines(bytes: Buffer, file: string): Generator<unknown> {
  let start = 0;
  while (start < bytes.length) {
    let end = bytes.indexOf(0x0a, start);
    if (end === -1) end = bytes.length;
    if (end - start > LINE_MAX_BYTES)
      throw new BackupFileError('too_large', `A line of ${file} is too long.`);
    const line = bytes.toString('utf8', start, end);
    start = end + 1;
    if (!line.trim()) continue;
    try {
      yield JSON.parse(line);
    } catch {
      throw new BackupFileError('invalid_backup', `A line of ${file} is not valid JSON.`);
    }
  }
}

// ── State of the instance, plan ───────────────────────────────────────────

export type RestoreMarker = { backupId: string; fingerprint: string; at: string };

export type InstanceState = {
  counts: Record<string, number>;
  users: Array<{
    id: string;
    username: string;
    is_admin: boolean;
    password_hash: string | null;
    totp_enabled: boolean;
    recovery_email: string | null;
  }>;
  /** The addresses active mail rules forward to, by rule id. */
  forwards: Map<string, string[]>;
  marker: RestoreMarker | null;
  /** The system settings (the restore marker aside): the plan warns about the sensitive ones it changes. */
  settings: Record<string, string>;
  /** Files of the team chat that are here with their bytes. */
  chatFiles: number;
  /** The private conversations of the team chat that are here. */
  privateChats: PrivateChats;
  /** Everything here: whether a backup already restored is still what the server holds. */
  fingerprint: string;
  /** What people did: whether the plan they were shown still holds. */
  planFingerprint: string;
};

/** The addresses an inbox rule forwards mail to; none while it is off. */
function forwardsOf(rule: { enabled?: unknown; actions?: unknown }): string[] {
  if (rule.enabled === false || !Array.isArray(rule.actions)) return [];
  return rule.actions.flatMap((a: { type?: unknown; value?: unknown } | null) =>
    a?.type === 'forward' && typeof a.value === 'string' && a.value.trim() ? [a.value.trim()] : [],
  );
}

/** What a restore would replace, and a hash of it: the plan hash changes when any of it does. */
export async function instanceState(db: Database): Promise<InstanceState> {
  const counts: Record<string, number> = {};
  // Without what the server adds or removes by itself: a plan is refused for what someone did, not for a mail that came.
  const byPeople: Record<string, number> = {};
  for (const r of RECORDS) {
    const where = r.where ? sql` WHERE ${sql.raw(r.where)}` : sql``;
    const { rows } = await sql<{ n: string | number; p: string | number }>`
      SELECT count(*) AS n, count(*) FILTER (WHERE ${sql.raw(r.byPeople ?? 'true')}) AS p
        FROM ${sql.table(r.table)}${where}`.execute(db);
    counts[r.table] = Number(rows[0]?.n ?? 0);
    byPeople[r.table] = Number(rows[0]?.p ?? 0);
  }
  // Also what a restore turns back for each person: a password changed since the dry run changes the plan.
  const users = await db
    .selectFrom('users')
    .select(['id', 'username', 'is_admin', 'password_hash', 'totp_enabled', 'recovery_email'])
    .orderBy('id')
    .execute();
  const rules = await db.selectFrom('inbox_rules').select(['id', 'enabled', 'actions']).execute();
  const forwards = new Map(rules.map((x) => [x.id, forwardsOf(x)]));
  const markerRow = await db
    .selectFrom('system_settings')
    .select('value')
    .where('key', '=', RESTORED_MARKER)
    .executeTakeFirst();
  let marker: RestoreMarker | null = null;
  try {
    marker = markerRow ? (JSON.parse(markerRow.value) as RestoreMarker) : null;
  } catch {
    marker = null;
  }
  const settingRows = await db
    .selectFrom('system_settings')
    .select(['key', 'value'])
    .where('key', 'not in', [RESTORED_MARKER, BACKFILL_KEY])
    .orderBy('key')
    .execute();
  const settings = Object.fromEntries(settingRows.map((r) => [r.key, r.value]));
  // One setting less than the rows there are: the walk over the old mails writes its own (inlineImagesBackfill.ts).
  counts.system_settings = settingRows.length;
  byPeople.system_settings = settingRows.length;
  const fingerprint = sha256Hex(JSON.stringify({ counts, users, settings }));
  const planFingerprint = sha256Hex(JSON.stringify({ counts: byPeople, users, settings }));
  return {
    counts,
    users,
    forwards,
    marker,
    settings,
    chatFiles: (await chatFilesSize(db)).files,
    privateChats: await privateConversations(db),
    fingerprint,
    planFingerprint,
  };
}

export type RestorePlan = {
  dryRun: true;
  mode: 'replace';
  backupId: string;
  createdAt: string;
  app: { name: string; version: string };
  includesSecrets: boolean;
  counts: Record<string, number>;
  existing: Record<string, number>;
  needsWipeConfirm: boolean;
  alreadyRestored: boolean;
  staysSignedIn: boolean;
  warnings: Warning[];
  planHash: string;
};

/** Settings that open or close a door; a restore that changes one says so in its plan. */
const SENSITIVE_SETTINGS = [
  'registration_open',
  'internal_auth_disabled',
  'mfa_enforcement',
  'mfa_device_trust',
  'auth_max_attempts',
  'auth_window_minutes',
  'allow_private_hosts',
  'allow_insecure_tls',
  'allow_nonstandard_ports',
  'api_tokens_enabled',
  'custom_css',
  'ai_instance',
  SYSTEM_EMAIL_KEY,
];

function sensitiveChanges(backup: ParsedBackup, state: InstanceState): string[] {
  const incoming = new Map<string, unknown>();
  for (const row of backup.records.get('systemSetting') ?? []) incoming.set(String(row.key), row.value);
  const out: string[] = [];
  for (const key of SENSITIVE_SETTINGS) {
    const now = state.settings[key];
    const next = key === PASSWORDS_OFF && incoming.has(key) ? 'false' : incoming.get(key);
    // The system email settings cannot be compared (the password is sealed differently): named when present.
    if (key === SYSTEM_EMAIL_KEY ? now !== undefined || next !== undefined : now !== next) out.push(key);
  }
  const providers = backup.records.get('oidcProvider') ?? [];
  if (providers.length)
    out.push(`single sign-on providers (${providers.map((p) => String(p.issuer_url)).join(', ')})`);
  if ((backup.records.get('instanceKey') ?? []).length) out.push('instance keys');
  return out;
}

/** As many names as a warning's sentence holds; its `items` has them all. */
const NAMED_MAX = 20;
const named = (items: string[]) =>
  items.length > NAMED_MAX
    ? `${items.slice(0, NAMED_MAX).join(', ')} and ${items.length - NAMED_MAX} more`
    : items.join(', ');

const secretOf = (backup: ParsedBackup, v: unknown): string | null => {
  const id = (v as { $secret?: unknown } | null | undefined)?.$secret;
  const secret = typeof id === 'string' ? backup.secrets.get(id) : undefined;
  return secret && 's' in secret ? secret.s : null;
};

/**
 * The administrators of the backup, and those of them who can sign in after it is restored. Only a password does:
 * passkeys are not carried, there is no single sign-on, and a reset link is only sent to who has a password. Where
 * two-factor is required, a person without it who has a recovery address needs the code this server mails there.
 */
function signInsBack(backup: ParsedBackup, sendsMail: boolean): { admins: string[]; able: Set<string> } {
  const settings = new Map((backup.records.get('systemSetting') ?? []).map((r) => [r.key, r.value]));
  const mail = settings.get(SYSTEM_EMAIL_KEY) as
    | { host?: unknown; user?: unknown; pass?: unknown }
    | null
    | undefined;
  const mails =
    sendsMail && typeof mail === 'object' && Boolean(mail?.host && mail.user && secretOf(backup, mail.pass));
  const required = settings.get('mfa_enforcement') === 'required';
  const admins = (backup.records.get('user') ?? []).filter((u) => u.is_admin === true);
  const able = admins.filter((u) => {
    if (!backup.includesSecrets || !secretOf(backup, u.password_hash)) return false;
    const twoFactor = u.totp_enabled === true && Boolean(u.totp_secret);
    return twoFactor || !required || !u.recovery_email || mails;
  });
  const nameOf = (u: Row) => String(u.username);
  return { admins: admins.map(nameOf), able: new Set(able.map(nameOf)) };
}

/**
 * The same account under another name. An administrator may have renamed the person since, or the file was made to hand the
 * account to someone else: nothing tells, so it is not taken for the same person.
 */
const takesAnotherName = (row: Row, now: InstanceState['users'][number]) =>
  now.id === String(row.id) && now.username.toLowerCase() !== String(row.username).toLowerCase();

/** What the restore turns back to the day of the backup, person by person: nothing of it may come as a surprise. */
function comesBack(backup: ParsedBackup, state: InstanceState): Warning[] {
  const byId = new Map(state.users.map((u) => [u.id, u]));
  const byName = new Map(state.users.map((u) => [u.username.toLowerCase(), u]));
  const nowOf = (row: Row) => byId.get(String(row.id)) ?? byName.get(String(row.username).toLowerCase());
  const users: string[] = [];
  const admins: string[] = [];
  const passwords: string[] = [];
  const twoFactorOff: string[] = [];
  const recovery: string[] = [];
  const renamed: string[] = [];
  const names = new Map<string, string>();
  for (const row of backup.records.get('user') ?? []) {
    const name = String(row.username);
    names.set(String(row.id), name);
    const now = nowOf(row);
    if (now && takesAnotherName(row, now)) renamed.push(`${now.username} → ${name}`);
    if (row.is_admin === true && !now?.is_admin) admins.push(name);
    if (!now) {
      users.push(name);
      continue;
    }
    if ((row.recovery_email ?? null) !== now.recovery_email) recovery.push(name);
    // Without secrets everyone loses both: `no_secrets` says it.
    if (!backup.includesSecrets) continue;
    if (secretOf(backup, row.password_hash) !== now.password_hash) passwords.push(name);
    if (now.totp_enabled && !(row.totp_enabled && row.totp_secret)) twoFactorOff.push(name);
  }
  const forwards: string[] = [];
  for (const row of backup.records.get('rule') ?? []) {
    const active = new Set(state.forwards.get(String(row.id)) ?? []);
    for (const to of forwardsOf(row)) {
      if (!active.has(to)) forwards.push(`${names.get(String(row.user_id)) ?? '?'}: ${to}`);
    }
  }
  const day = backup.manifest.createdAt;
  const out: Warning[] = [
    backup.includesSecrets
      ? {
          code: 'goes_back',
          message: `Everything goes back to ${day}: passwords, two-factor, administrators, mail rules, forwards and shares. What was changed or removed since then comes back.`,
        }
      : {
          code: 'goes_back_no_secrets',
          message: `Everything but the passwords goes back to ${day}: administrators, mail rules, forwards and shares. What was changed or removed since then comes back.`,
        },
  ];
  const add = (code: string, sentence: string, items: string[]) => {
    if (items.length) out.push({ code, message: `${sentence}: ${named(items)}.`, items });
  };
  // First: whoever has that name in the backup gets the account of someone else, with all that is in it.
  if (backup.chat?.private === false) {
    add(
      'accounts_renamed_apart',
      'These accounts take another name, that of the backup, and lose the private conversations they have on this server, unless you give them that name here first',
      renamed,
    );
  } else add('accounts_renamed', 'These accounts take another name, that of the backup', renamed);
  add('admins_back', 'Will be administrators, and are not today', admins);
  // On a server just installed everyone is missing: that is what the restore is for.
  if (state.users.length > 1) add('users_back', 'Accounts this server no longer has come back', users);
  add('passwords_back', 'The password of the day of the backup works again, not the present one', passwords);
  add('two_factor_off', 'Two-factor will be off', twoFactorOff);
  add('recovery_back', 'The recovery address goes back to the one of the backup', recovery);
  add('forwards_back', 'Mail rules will forward mail again', forwards);
  return out;
}

/** What becomes of the conversations: those of this server, and those of the backup. */
function chatWarnings(backup: ParsedBackup, state: InstanceState): Warning[] {
  const chatHere = (state.counts.chat_orgs ?? 0) > 0;
  const filesHere = state.chatFiles;
  if (!backup.chat) {
    return [
      chatHere
        ? {
            code: 'chat_deleted',
            message:
              'This backup was made before backups held the team chat: the organisations, conversations and messages on this server are deleted, and none comes back.',
          }
        : {
            code: 'chat_absent',
            message:
              'This backup was made before backups held the team chat: no conversation comes back with it.',
          },
    ];
  }
  if (!backup.chat.private) return channelWarnings(backup, state, chatHere);
  const out: Warning[] = [];
  if (chatHere) {
    out.push({
      code: 'chat_goes_back',
      message:
        'The team chat goes back to the day of the backup: the messages and files sent since are deleted for good.',
    });
  }
  if (!backup.chat.files && filesHere > 0) {
    out.push({
      code: 'chat_files_lost',
      message: `This backup was made without the files of the team chat: every file of the conversations on this server (${filesHere}) is deleted for good, and none comes back.`,
    });
  }
  if (!backup.chat.files && (backup.counts.chatFile ?? 0) > 0) {
    out.push(namesOnly(backup));
  }
  return out;
}

/**
 * What becomes of the private conversations of this server in the restore of a backup that holds none: one stays while
 * somebody who can read it is still of its organisation after it, under the same name, as when an account is deleted.
 */
function privateFate(backup: ParsedBackup, state: InstanceState) {
  const now = new Map(state.users.map((u) => [u.id, u]));
  const others = new Set(
    (backup.records.get('user') ?? [])
      .filter((row) => {
        const u = now.get(String(row.id));
        return u && takesAnotherName(row, u);
      })
      .map((row) => String(row.id)),
  );
  const people = new Set(
    (backup.records.get('chatPerson') ?? [])
      .filter((p) => !others.has(String(p.user_id)))
      .map((p) => `${p.org_id} ${p.user_id}`),
  );
  const stays = (c: PrivateConversation) => c.people.some((id) => people.has(`${c.orgId} ${id}`));
  const written = state.privateChats.conversations.filter((c) => c.written);
  const kept = backup.chat && !backup.chat.private ? written.filter(stays) : [];
  return { kept, lost: written.length - kept.length };
}

/** The same, for a backup that holds the channels only. How many private conversations there are is not said. */
function channelWarnings(backup: ParsedBackup, state: InstanceState, chatHere: boolean): Warning[] {
  const { kept, lost } = privateFate(backup, state);
  const out: Warning[] = [];
  if (chatHere) {
    out.push({
      code: 'chat_teams_go_back',
      message:
        'The channels of the team chat go back to the day of the backup: the messages and files sent in them since are deleted for good.',
    });
  }
  const only = 'Only a backup with secrets holds the private conversations of the team chat';
  if (lost > 0 && kept.length > 0) {
    out.push({
      code: 'chat_private_some_lost',
      message: `${only}. Those of this server whose people are not in this backup are deleted for good; the others stay.`,
    });
  } else if (lost > 0) {
    out.push({
      code: 'chat_private_lost',
      message: `${only}. Those of this server are deleted for good: their people are not in this backup.`,
    });
  } else if (kept.length > 0) {
    out.push({ code: 'chat_private_kept', message: `${only}. Those of this server stay as they are.` });
  } else {
    out.push({ code: 'chat_private_absent', message: `${only}: none comes back with this one.` });
  }
  const files = backup.chat?.files ? 0 : state.chatFiles - kept.reduce((n, c) => n + c.storedFiles, 0);
  if (files > 0) {
    out.push({
      code: 'chat_team_files_lost',
      message:
        'This backup was made without the files of the team chat: every file of the channels on this server is deleted for good, and none comes back.',
    });
  }
  if (!backup.chat?.files && (backup.counts.chatFile ?? 0) > 0) out.push(namesOnly(backup));
  return out;
}

const namesOnly = (backup: ParsedBackup): Warning => ({
  code: 'chat_no_files',
  message: `This backup was made without the files of the team chat (${backup.counts.chatFile}): their messages come back with their names only.`,
});

const isRestored = (backup: ParsedBackup, state: InstanceState) =>
  state.marker?.backupId === backup.manifest.backupId && state.marker.fingerprint === state.fingerprint;

/** « Nothing to do » is part of the plan: it never turns into a restore by itself. */
export const planHashOf = (backup: ParsedBackup, state: InstanceState) =>
  sha256Hex(
    `${backup.fileSha256}:replace:${state.planFingerprint}:${state.marker?.backupId ?? ''}:${isRestored(backup, state)}:${privateFate(backup, state).lost > 0}`,
  );

/** The user of the backup the restoring admin's session moves to, if any. */
export function restoredAdmin(backup: ParsedBackup, username: string): Row | undefined {
  const name = username.toLowerCase();
  return (backup.records.get('user') ?? []).find(
    (u) => String(u.username).toLowerCase() === name && u.is_admin === true,
  );
}

export function planRestore(
  backup: ParsedBackup,
  state: InstanceState,
  admin: { id: string; username: string },
  appVersion: string,
  /** Whether this server may send mail at all. */
  sendsMail = true,
): RestorePlan {
  const alreadyRestored = isRestored(backup, state);
  // What it replaces. Of the private conversations a warning alone says what becomes: no figure here is of them.
  const apart = backup.chat?.private === false ? state.privateChats.rows : {};
  const existing = Object.fromEntries(
    Object.entries(state.counts)
      .map(([table, n]) => [table, n - (apart[table] ?? 0)] as const)
      .filter(([, n]) => n > 0),
  );
  const staysSignedIn = Boolean(restoredAdmin(backup, admin.username));
  const { admins, able } = signInsBack(backup, sendsMail);
  if (!staysSignedIn && able.size === 0 && !alreadyRestored) {
    throw new BackupFileError(
      'nobody_back',
      `After this restore nobody could administer this server: no administrator of the backup could sign in, and none has your name. Make a backup with its passwords and keys${
        admins.length
          ? `, or create on this server an administrator with the name of one in the backup (${named(admins)}) and restore signed in as them`
          : ' that has an administrator'
      }.`,
      undefined,
      admins,
    );
  }
  const warnings: Warning[] = alreadyRestored ? [] : comesBack(backup, state);
  // Without secrets it is everyone, and `no_secrets` says it.
  if (backup.includesSecrets && !alreadyRestored) {
    const out = admins.filter((name) => !able.has(name));
    if (able.size === 0) {
      warnings.push({
        code: 'only_you',
        message:
          'After this restore no administrator can sign in again. You stay signed in: before you sign out, set your password in the list of users and check the system email.',
      });
    } else if (out.length) {
      warnings.push({
        code: 'admins_no_way',
        message: `Administrators who will not be able to sign in: ${named(out)}.`,
        items: out,
      });
    }
  }
  if (!backup.includesSecrets) {
    warnings.push({
      code: 'no_secrets',
      message:
        'This backup holds no secrets: users set a new password (reset link), mail and calendar passwords are entered again, two-factor and private PGP keys are gone. Right after the restore you have five minutes to set your password, then those of the others, in the list of users.',
    });
  }
  warnings.push({
    code: 'passkeys_excluded',
    message: 'Passkeys are not in backups: users sign in with their password and add their passkeys again.',
  });
  if (!alreadyRestored) warnings.push(...chatWarnings(backup, state));
  if (!staysSignedIn) {
    warnings.push({
      code: 'signed_out',
      message: `The backup has no admin named ${admin.username}: you will be signed out after the restore.`,
    });
  }
  const changed = sensitiveChanges(backup, state);
  if (changed.length) {
    warnings.push({
      code: 'sensitive_settings',
      message: `The restore changes security settings of this server: ${changed.join(', ')}.`,
    });
  }
  const scheduled = backup.counts.scheduledMessage ?? 0;
  if (scheduled > 0 && !alreadyRestored) {
    warnings.push({
      code: 'scheduled_paused',
      message: `Scheduled messages come back paused (${scheduled}): some may have been sent since the backup. Each person decides which ones still leave.`,
    });
  }
  if (!backup.encrypted) {
    warnings.push({
      code: 'not_encrypted',
      message:
        'This file is from an older Plimail: contacts, calendars and the list of users in it can be read without the passphrase. Make a new backup after the restore and delete this one.',
    });
  }
  if (backup.manifest.app.version !== appVersion) {
    warnings.push({
      code: 'other_version',
      message: `The backup was made by Plimail ${backup.manifest.app.version}; this server runs ${appVersion}.`,
    });
  }
  return {
    dryRun: true,
    mode: 'replace',
    backupId: backup.manifest.backupId,
    createdAt: backup.manifest.createdAt,
    app: backup.manifest.app,
    includesSecrets: backup.includesSecrets,
    counts: backup.counts,
    existing,
    needsWipeConfirm: state.users.some((u) => u.id !== admin.id),
    alreadyRestored,
    staysSignedIn,
    warnings,
    planHash: planHashOf(backup, state),
  };
}

// ── Execution ─────────────────────────────────────────────────────────────

export class PlanChanged extends Error {}

/** Mail cache tables emptied first with TRUNCATE: deleting them row by row through the cascade is slow. */
const CACHE_TABLES = [
  'messages',
  'folders',
  'mail_invites',
  'pending_flag_pushes',
  'unfetchable_uids',
  'inbox_rule_forwards',
];

const ARRAY_ITEM = (v: unknown) =>
  v === null ? 'NULL' : `"${String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

/** An insert the database refused: reported by record kind and SQLSTATE, never with the database's text. */
class UnfitRows extends Error {
  readonly kind: string;
  readonly code: string;
  constructor(kind: string, cause: unknown) {
    super(`insert of ${kind} records failed`, { cause });
    this.kind = kind;
    this.code = String((cause as { code?: unknown }).code ?? '');
  }
}

class Unfit extends BackupFileError {
  constructor(message: string) {
    super('invalid_backup', message);
  }
}

/**
 * The bytes of a file larger than one slice wait here, and the database puts them together: this process never holds more
 * than a slice of it. A table of the transaction alone, emptied after each file.
 */
const SLICES = 'backup_file_slices';
const SLICES_JOINED = `(SELECT string_agg(data, ''::bytea ORDER BY seq) FROM pg_temp.${SLICES})`;
const SLICED = Symbol('in the table of slices');
type FileBytes = Buffer | typeof SLICED | null;
type RowToWrite = { row: Row; bytes: FileBytes };

type Resolver = {
  secret(id: unknown, kind: string): SecretValue;
  file(path: unknown): Buffer;
};

function columnValue(
  r: RecordSpec,
  col: string,
  value: unknown,
  type: string,
  row: Row,
  key: string,
  res: Resolver,
  versionOf: (id: string) => number | undefined,
  bytes: FileBytes,
): unknown {
  const c: ColumnSpec = r.columns[col] === true ? {} : (r.columns[col] as ColumnSpec);
  // None: the file was not in the backup. No stored file is empty, so its row says it is missing.
  if (c.bytes) return bytes === SLICED ? sql.raw(SLICES_JOINED) : (bytes ?? Buffer.alloc(0));
  if (value === null || value === undefined) return null;
  if (typeof value === 'object' && !Array.isArray(value)) {
    const marker = value as { $secret?: unknown; $file?: unknown; $bytes?: unknown };
    if ('$secret' in marker) {
      if (!c.secret) throw new Unfit(`${r.kind}.${col} is not a secret field.`);
      const s = res.secret(marker.$secret, r.kind);
      if (c.secret === 'sealed') {
        if (!('b' in s)) throw new Unfit(`${r.kind}.${col} holds the wrong kind of secret.`);
        const aad = r.aad?.[col]?.(row, { versionOf });
        if (!aad) throw new Unfit(`${r.kind}.${col} cannot be sealed.`);
        return encryptBytes(Buffer.from(s.b, 'base64'), key, SCHEDULED_PURPOSE, aad);
      }
      if (!('s' in s)) throw new Unfit(`${r.kind}.${col} holds the wrong kind of secret.`);
      return c.secret === 'enc' ? encrypt(s.s, key) : s.s;
    }
    if ('$file' in marker) {
      if (!c.file) throw new Unfit(`${r.kind}.${col} is not a file field.`);
      return res.file(marker.$file);
    }
    if ('$bytes' in marker && type === 'bytea') return Buffer.from(String(marker.$bytes), 'base64');
  }
  if (type === 'jsonb' || type === 'json') return JSON.stringify(value);
  if (type === 'ARRAY') {
    if (!Array.isArray(value)) throw new Unfit(`${r.kind}.${col} must be a list.`);
    return `{${value.map(ARRAY_ITEM).join(',')}}`;
  }
  if (type === 'bytea') throw new Unfit(`${r.kind}.${col} must be bytes.`);
  if (typeof value === 'object') {
    // The system email settings: a JSON text whose password went to the secrets.
    if (
      r.kind === 'systemSetting' &&
      col === 'value' &&
      row.key === SYSTEM_EMAIL_KEY &&
      !Array.isArray(value)
    ) {
      const cfg = { ...(value as Record<string, unknown>) };
      const pass = cfg.pass as { $secret?: unknown } | null | undefined;
      if (pass && typeof pass === 'object') {
        const s = res.secret(pass.$secret, r.kind);
        if (!('s' in s)) throw new Unfit('The system email password is malformed.');
        cfg.pass = encrypt(s.s, key);
      }
      return JSON.stringify(cfg);
    }
    throw new Unfit(`${r.kind}.${col} has a value of the wrong type.`);
  }
  return value;
}

const ROWS_PER_INSERT = 100;

async function insertRows(
  trx: Database,
  r: RecordSpec,
  types: Map<string, string>,
  rows: readonly RowToWrite[],
  cell: (col: string, row: Row, bytes: FileBytes) => unknown,
): Promise<void> {
  const cols = Object.keys(r.columns).filter((c) => types.has(c));
  const values: RawBuilder<unknown>[] = rows.map(
    ({ row, bytes }) =>
      sql`(${sql.join(cols.map((c) => (c in row ? sql`${cell(c, row, bytes)}` : sql`DEFAULT`)))})`,
  );
  const overriding = r.identity ? sql`OVERRIDING SYSTEM VALUE` : sql``;
  try {
    await sql`INSERT INTO ${sql.table(r.table)} (${sql.join(cols.map((c) => sql.ref(c)))}) ${overriding} VALUES ${sql.join(values)}`.execute(
      trx,
    );
  } catch (err) {
    throw new UnfitRows(r.kind, err);
  }
}

/**
 * The next number of an identity column is over every one written, and over those this server already gave: an open tab
 * or a phone may still remember them.
 */
async function continueNumbering(trx: Database, types: ColumnTypes): Promise<void> {
  for (const r of RECORDS) {
    if (!r.identity || !types.has(r.table)) continue;
    const { rows } = await sql<{ s: string }>`
      SELECT pg_get_serial_sequence(${r.table}, ${r.identity}) AS s`.execute(trx);
    const sequence = rows[0]?.s;
    if (!sequence) throw new Error(`${r.table}.${r.identity} has no sequence`);
    await sql`SELECT setval(${sequence}::regclass, GREATEST((SELECT last_value FROM ${sql.raw(sequence)}),
      (SELECT max(${sql.ref(r.identity)}) FROM ${sql.table(r.table)})))`.execute(trx);
  }
}

/** The highest number given to a message of this server. */
async function lastNumber(trx: Database): Promise<bigint> {
  const { rows } = await sql<{ s: string }>`
    SELECT pg_get_serial_sequence('chat_messages', 'seq') AS s`.execute(trx);
  const { rows: last } = await sql<{ n: string }>`
    SELECT GREATEST((SELECT last_value FROM ${sql.raw(rows[0]?.s as string)}),
      (SELECT max(seq) FROM chat_messages))::text AS n`.execute(trx);
  return BigInt(last[0]?.n ?? '0');
}

export type ExecuteOptions = {
  encryptionKey: string;
  planHash: string;
  onProgress?: (kind: string, rows: number) => void;
  now?: () => number;
};

export type ExecuteResult = { rows: number; counts: Record<string, number>; alreadyRestored: boolean };

/**
 * Replaces the instance's setup with the backup's, in one transaction under the backup lock. Refuses
 * (PlanChanged) when the file or the instance is not what the dry run saw; writes nothing when this backup
 * was already restored and nothing changed since.
 */
export async function executeRestore(
  db: Database,
  backup: ParsedBackup,
  opts: ExecuteOptions,
): Promise<ExecuteResult> {
  const now = opts.now ?? Date.now;
  try {
    return await db.transaction().execute(async (trx) => {
      const { rows: lock } = await sql<{
        ok: boolean;
      }>`SELECT pg_try_advisory_xact_lock(${BACKUP_LOCK_KEY}) AS ok`.execute(trx);
      if (!lock[0]?.ok) throw new BackupJobBusy();
      await sql`SET LOCAL lock_timeout = '30s'`.execute(trx);
      // The pool's limit is for the queries of a request (@plimail/core, db.ts).
      await sql`SET LOCAL statement_timeout = 0`.execute(trx);
      const state = await instanceState(trx);
      if (planHashOf(backup, state) !== opts.planHash) throw new PlanChanged();
      if (isRestored(backup, state)) {
        return { rows: 0, counts: backup.counts, alreadyRestored: true };
      }

      await sql`TRUNCATE ${sql.join(CACHE_TABLES.map((t) => sql.table(t)))} CASCADE`.execute(trx);
      // The team chat hangs from its organisations, not from users: left there, whoever administers the restored
      // instance could read the previous one's messages. First, so that no message is changed as its author goes.
      // The private ones a backup without secrets does not hold are put aside first, and stay.
      const channelsOnly = backup.chat?.private === false;
      if (channelsOnly) await putPrivateAside(trx);
      // Its messages are numbered from 1: they go after every number given here, those that stay included.
      const after = channelsOnly ? await lastNumber(trx) : 0n;
      await sql`TRUNCATE chat_orgs CASCADE`.execute(trx);
      // Cascades to every table that hangs from a user (accounts, calendars, contacts, sessions...).
      await sql`DELETE FROM users`.execute(trx);
      await sql`DELETE FROM oidc_providers`.execute(trx);
      await sql`DELETE FROM system_settings`.execute(trx);
      // Without secrets the backup has no instance key: this instance keeps its own.
      if (backup.includesSecrets) await sql`DELETE FROM instance_keys`.execute(trx);

      const types = await columnTypes(trx);
      const versions = new Map<string, number>();
      for (const s of backup.records.get('scheduledMessage') ?? [])
        versions.set(String(s.id), Number(s.version));
      const res: Resolver = {
        secret: (id, kind) => {
          const v = typeof id === 'string' ? backup.secrets.get(id) : undefined;
          if (!v) throw new Unfit(`A ${kind} record points at a secret the backup does not hold.`);
          return v;
        },
        file: (path) => {
          const f = typeof path === 'string' ? backup.files.get(path) : undefined;
          if (!f) throw new Unfit('A record points at a file the backup does not hold.');
          return f;
        },
      };
      const insert = async (r: RecordSpec, rows: RowToWrite[]) => {
        const tableTypes = types.get(r.table);
        if (!rows.length || !tableTypes) return;
        await insertRows(
          trx,
          r,
          tableTypes,
          rows.map((x) => ({ ...x, row: normalized(r, x.row, backup.includesSecrets, after) })),
          (col, row, bytes) =>
            columnValue(
              r,
              col,
              row[col],
              tableTypes.get(col) as string,
              row,
              opts.encryptionKey,
              res,
              (id) => versions.get(id),
              bytes,
            ),
        );
      };
      let total = 0;
      for (const r of SETUP_RECORDS) {
        const records = backup.records.get(r.kind) ?? [];
        if (!records.length) continue;
        for (let i = 0; i < records.length; i += ROWS_PER_INSERT) {
          await insert(
            r,
            records.slice(i, i + ROWS_PER_INSERT).map((row) => ({ row, bytes: null })),
          );
        }
        total += records.length;
        opts.onProgress?.(r.kind, total);
      }
      if (backup.chat) {
        let spec: RecordSpec | null = null;
        let batch: RowToWrite[] = [];
        const flush = async () => {
          const rows = batch;
          batch = [];
          if (spec) await insert(spec, rows);
          total += rows.length;
        };
        await sql`CREATE TEMPORARY TABLE ${sql.raw(SLICES)} (seq INTEGER NOT NULL, data BYTEA NOT NULL) ON COMMIT DROP`.execute(
          trx,
        );
        /** The record whose bytes are coming. */
        let file: { row: Row; left: number; slices: number } | null = null;
        for await (const item of backup.chat.read(trx)) {
          if ('slice' in item) {
            if (!file) throw new Unfit('The team chat holds bytes of no file.');
            file.left -= item.slice.length;
            const whole = file.slices === 0 && file.left === 0;
            if (!whole) {
              await sql`INSERT INTO ${sql.raw(SLICES)} (seq, data) VALUES (${file.slices}, ${item.slice})`.execute(
                trx,
              );
              file.slices++;
            }
            if (file.left > 0) continue;
            batch.push({ row: file.row, bytes: whole ? item.slice : SLICED });
            file = null;
            await flush();
            if (!whole) await sql`TRUNCATE ${sql.raw(SLICES)}`.execute(trx);
            continue;
          }
          if (spec && item.spec !== spec) {
            await flush();
            opts.onProgress?.(spec.kind, total);
          }
          spec = item.spec;
          if (item.size > 0) {
            await flush();
            file = { row: item.row, left: item.size, slices: 0 };
            continue;
          }
          batch.push({ row: item.row, bytes: null });
          if (batch.length >= ROWS_PER_INSERT) await flush();
        }
        await flush();
        if (spec) opts.onProgress?.((spec as RecordSpec).kind, total);
        if (channelsOnly) {
          try {
            await bringPrivateBack(trx);
          } catch (err) {
            throw new UnfitRows('private conversation', err);
          }
        }
        await continueNumbering(trx, types);
      }
      const restored = await instanceState(trx);
      const marker: RestoreMarker = {
        backupId: backup.manifest.backupId,
        fingerprint: restored.fingerprint,
        at: new Date(now()).toISOString(),
      };
      await trx
        .insertInto('system_settings')
        .values({ key: RESTORED_MARKER, value: JSON.stringify(marker), updated_at: new Date(now()) })
        .execute();
      return { rows: total, counts: backup.counts, alreadyRestored: false };
    });
  } catch (err) {
    const code = String((err as { code?: unknown }).code ?? '');
    // Data errors (22xxx) and constraint violations (23xxx): the backup does not hold together.
    if (err instanceof UnfitRows && /^2[23]/.test(err.code)) {
      throw new BackupFileError(
        'invalid_backup',
        `The ${err.kind} records of the backup do not fit this server (error ${err.code}).`,
      );
    }
    if (code === '55P03') throw new BackupJobBusy();
    if (err instanceof UnfitRows) throw err.cause;
    throw err;
  }
}
