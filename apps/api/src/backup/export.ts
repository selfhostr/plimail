// Builds a `plimail-backup` archive (specs/api/admin.md#backup-format) from one consistent snapshot of the
// database: a REPEATABLE READ transaction, so the rows of every table belong to the same moment.
import { randomUUID } from 'node:crypto';
import { BACKUP_CONTENT_FORMAT, BACKUP_FORMAT } from '@plimail/contract';
import { type Database, decrypt, decryptBytes, type Logger } from '@plimail/core';
import { PURPOSE as SCHEDULED_PURPOSE } from '@plimail/smtp';
import { sql } from 'kysely';
import { type OverLimit, packArchive, sha256Hex, unpackedSize } from './archive.ts';
import { chatFilesSize, writeChat } from './chat.ts';
import {
  type BackupKeys,
  deriveKeys,
  type Kdf,
  manifestMac,
  newKdf,
  seal,
  sealArchive,
  sealCheck,
} from './crypto.ts';
import { type StagedFile, StageWriter } from './stage.ts';
import { ArchiveWriter } from './stream.ts';
import {
  type ColumnSpec,
  type ColumnTypes,
  carried,
  columnTypes,
  DROP_ROW,
  ENTITIES,
  EXCLUDED,
  exactColumn,
  type RecordSpec,
  type Row,
  SETUP_RECORDS,
  SHARED_CONVERSATIONS,
} from './tables.ts';

/** The longest JSONL line, and the largest file, a backup writes or reads. */
export const LINE_MAX_BYTES = 4 * 1024 * 1024;
export const FILE_MAX_BYTES = 8 * 1024 * 1024;
/** The setting a restore leaves behind (backup/restore.ts); never exported. */
export const RESTORED_MARKER = 'backup_restored';
export const SYSTEM_EMAIL_KEY = 'system_email_config';
export const SECRETS_FILE = 'secrets.jsonl.enc';
/** The encrypted archive inside a backup file (format 2). */
export const ARCHIVE_FILE = 'backup.enc';

/** The advisory lock every backup job holds in its transaction ('plim' in ASCII). */
export const BACKUP_LOCK_KEY = 0x706c696d;

/** Another export or restore holds the backup lock. */
export class BackupJobBusy extends Error {}

/** No server can be set to restore a larger file (`BACKUP_MAX_BYTES`, config.ts). */
export const BACKUP_FILE_MAX_BYTES = 2 * 1024 * 1024 * 1024;

/** With the files of the team chat the backup would be larger than any server restores. */
export class ChatFilesTooLarge extends Error {}

/** `items`: the people or addresses the message names, for a client that words it itself. */
export type Warning = { code: string; message: string; items?: string[]; over?: OverLimit };

/** A secret in clear inside the archive's sealed file: text (`s`) or bytes in base64 (`b`). */
export type SecretValue = { s: string } | { b: string };

export type ExportOptions = {
  encryptionKey: string;
  includeSecrets: boolean;
  /** Without them, the messages of the team chat only name their files. Default true. */
  includeChatFiles?: boolean;
  passphrase?: string;
  appVersion: string;
  log: Logger;
  kdfLogN?: number;
  /** The largest file made; tests lower it. */
  maxFileBytes?: number;
  now?: () => number;
};

export type BuiltBackup = {
  /** The finished file, in the database until it is downloaded: the caller deletes it. */
  file: StagedFile;
  /** What the archive inside unpacks to: a restore limits it too. */
  contentBytes: number;
  backupId: string;
  createdAt: string;
  counts: Record<string, number>;
  warnings: Warning[];
};

/** A value as JSON: dates as ISO text, bytes as `{ "$bytes": base64 }`. */
export function toJson(v: unknown): unknown {
  if (v instanceof Date) return v.toISOString();
  if (Buffer.isBuffer(v) || v instanceof Uint8Array) return { $bytes: Buffer.from(v).toString('base64') };
  return v;
}

/** The lines as one file, without joining them into a string first. */
function linesFile(lines: string[]): Buffer {
  const out = Buffer.allocUnsafe(lines.reduce((n, l) => n + Buffer.byteLength(l) + 1, 0));
  let at = 0;
  for (const l of lines) {
    at += out.write(l, at, 'utf8');
    at = out.writeUInt8(0x0a, at);
  }
  return out;
}

const spec = (c: ColumnSpec | true): ColumnSpec => (c === true ? {} : c);

export type Collected = {
  lines: Map<string, string[]>;
  files: Array<{ path: string; data: Buffer }>;
  secrets: Array<{ id: string; value: SecretValue }>;
  counts: Record<string, number>;
  warnings: Warning[];
};

/** Reads every carried row into records, secrets out of the lines. Exported for the round-trip test. */
export async function collect(
  db: Database,
  opts: { encryptionKey: string; includeSecrets: boolean; log: Logger },
): Promise<Collected> {
  const out: Collected = { lines: new Map(), files: [], secrets: [], counts: {}, warnings: [] };
  const undecryptable = new Set<string>();
  const versions = new Map<string, number>();
  const ctx = { versionOf: (id: string) => versions.get(id) };
  const addSecret = (value: SecretValue) => {
    const id = `s${out.secrets.length + 1}`;
    out.secrets.push({ id, value });
    return { $secret: id };
  };
  // A secret that does not decrypt under ENCRYPTION_KEY: never a reason to fail the whole backup.
  const quiet = { error: () => {} };

  const types = await columnTypes(db);
  if (!opts.includeSecrets) await numberShared(db);
  for (const r of SETUP_RECORDS) {
    const rows = await selectRows(db, r, types, opts.includeSecrets);
    const lines: string[] = out.lines.get(r.entity) ?? [];
    out.lines.set(r.entity, lines);
    let count = 0;
    rowLoop: for (const row of rows) {
      if (r.kind === 'scheduledMessage') versions.set(String(row.id), Number(row.version));
      const data: Row = {};
      for (const [col, raw] of Object.entries(r.columns)) {
        const c = spec(raw);
        const v = row[col];
        if (c.file) {
          if (v === null || v === undefined) {
            data[col] = null;
            continue;
          }
          const path = `files/${r.kind.toLowerCase()}/${String(row[r.key[0] as string])}`;
          out.files.push({ path, data: Buffer.from(v as Uint8Array) });
          data[col] = { $file: path };
          continue;
        }
        if (c.secret) {
          if (v === null || v === undefined || v === '') {
            data[col] = v ?? null;
            continue;
          }
          let clear: SecretValue | null = null;
          if (opts.includeSecrets) {
            if (c.secret === 'plain') clear = { s: String(v) };
            else if (c.secret === 'enc') {
              const s = decrypt(String(v), opts.encryptionKey, quiet);
              clear = s === null ? null : { s };
            } else {
              const aad = r.aad?.[col]?.(row, ctx);
              const bytes = aad
                ? decryptBytes(v as Uint8Array, opts.encryptionKey, SCHEDULED_PURPOSE, aad)
                : null;
              clear = bytes ? { b: bytes.toString('base64') } : null;
            }
            if (!clear) undecryptable.add(`${r.table}.${col}`);
          }
          if (clear) {
            data[col] = addSecret(clear);
            continue;
          }
          if (c.without === DROP_ROW) continue rowLoop;
          data[col] = c.without ?? null;
          continue;
        }
        data[col] = toJson(v);
      }
      if (r.kind === 'systemSetting' && data.key === SYSTEM_EMAIL_KEY && typeof data.value === 'string') {
        // A restore only takes this setting as an object (its password a sealed reference or null).
        const cfg = systemEmailOut(data.value, opts, addSecret, undecryptable);
        if (cfg === null) continue;
        data.value = cfg;
      }
      r.onExport?.(data, opts.includeSecrets);
      const line = JSON.stringify({ kind: r.kind, v: r.v, data });
      if (Buffer.byteLength(line) > LINE_MAX_BYTES) {
        throw new Error(`a ${r.kind} row is larger than a backup line may be (${LINE_MAX_BYTES} bytes)`);
      }
      lines.push(line);
      count++;
    }
    out.counts[r.kind] = count;
  }
  for (const f of out.files) {
    if (f.data.length > FILE_MAX_BYTES) throw new Error(`${f.path} is larger than a backup file may be`);
  }
  if (!opts.includeSecrets) {
    out.warnings.push({
      code: 'no_secrets',
      message:
        'Without secrets: passwords, two-factor, mail and calendar passwords, private PGP keys, scheduled messages and the webhooks of the team chat are not in the backup; its bots come back off.',
    });
  }
  if (undecryptable.size) {
    opts.log.warn(
      { columns: [...undecryptable] },
      'backup: stored secrets that do not decrypt were left out',
    );
    out.warnings.push({
      code: 'undecryptable_secrets',
      message: `Some stored secrets do not decrypt with ENCRYPTION_KEY and were left out (${[...undecryptable].join(', ')}).`,
    });
  }
  out.warnings.push({
    code: 'passkeys_excluded',
    message:
      'Passkeys are not in backups: after a restore, users sign in with their password and add them again.',
  });
  return out;
}

/** The system email settings with the SMTP password moved to the secrets (or dropped). */
function systemEmailOut(
  value: string,
  opts: { encryptionKey: string; includeSecrets: boolean },
  addSecret: (v: SecretValue) => unknown,
  undecryptable: Set<string>,
): unknown | null {
  let cfg: unknown;
  try {
    cfg = JSON.parse(value);
  } catch {
    return null;
  }
  if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) return null;
  const obj = { ...(cfg as Record<string, unknown>) };
  if (typeof obj.pass === 'string' && obj.pass) {
    const clear = opts.includeSecrets ? decrypt(obj.pass, opts.encryptionKey, { error: () => {} }) : null;
    if (opts.includeSecrets && clear === null) undecryptable.add(`system_settings.${SYSTEM_EMAIL_KEY}`);
    obj.pass = clear === null ? null : addSecret({ s: clear });
  }
  return obj;
}

/**
 * The numbers the messages have in a backup without the private conversations: one after the other, in their order
 * (backup/chat.ts gives the same). A read mark points at one of them.
 */
async function numberShared(db: Database): Promise<void> {
  await sql`CREATE TEMPORARY TABLE backup_numbers ON COMMIT DROP AS
    SELECT seq, row_number() OVER (ORDER BY seq) AS n FROM chat_messages
    WHERE conversation_id IN (${sql.raw(SHARED_CONVERSATIONS)})`.execute(db);
  await sql`CREATE INDEX ON backup_numbers (seq, n)`.execute(db);
}
const READ_MARK = sql`coalesce((SELECT b.n FROM backup_numbers b
  WHERE b.seq <= chat_conversation_members.last_read_seq ORDER BY b.seq DESC LIMIT 1), 0) AS last_read_seq`;

async function selectRows(
  db: Database,
  r: RecordSpec,
  types: ColumnTypes,
  withPrivate: boolean,
): Promise<Row[]> {
  const cols = sql.join(
    Object.keys(r.columns).map((c) => {
      if (c === 'last_read_seq' && !withPrivate) return READ_MARK;
      return r.table.startsWith('chat_') ? exactColumn(r, c, types) : sql.ref(c);
    }),
  );
  const where = sql` WHERE ${sql.raw(carried(r, withPrivate))}`;
  const order = sql.join(r.key.map((c) => sql.ref(c)));
  const { rows } =
    await sql<Row>`SELECT ${cols} FROM ${sql.table(r.table)}${where} ORDER BY ${order}`.execute(db);
  return rows;
}

export const backupFilename = (createdAt: string) =>
  `plimail-backup-${createdAt.slice(0, 19).replace(/:/g, '-')}.tar.gz`;

/**
 * Reads the database and writes the backup file: the archive of the records, signed, inside an envelope that
 * encrypts all of it, then the team chat in encrypted parts. Whoever finds the file learns nothing from it without the passphrase, which is why there
 * is no backup without one, even without secrets.
 */
export async function buildBackup(db: Database, opts: ExportOptions): Promise<BuiltBackup> {
  const now = opts.now ?? Date.now;
  if (!opts.passphrase) throw new Error('a backup needs a passphrase');
  const kdf = newKdf(opts.kdfLogN);
  const keys = await deriveKeys(opts.passphrase, kdf);
  return db
    .transaction()
    .setIsolationLevel('repeatable read')
    .execute(async (trx) => {
      // The same lock as a restore (backup/restore.ts): never both at once, even across processes.
      const { rows } = await sql<{
        ok: boolean;
      }>`SELECT pg_try_advisory_xact_lock(${BACKUP_LOCK_KEY}) AS ok`.execute(trx);
      if (!rows[0]?.ok) throw new BackupJobBusy();
      // The pool's limit is for the queries of a request (@plimail/core, db.ts).
      await sql`SET LOCAL statement_timeout = 0`.execute(trx);
      const maxFileBytes = opts.maxFileBytes ?? BACKUP_FILE_MAX_BYTES;
      const withFiles = opts.includeChatFiles !== false;
      if (withFiles && (await chatFilesSize(trx, opts.includeSecrets)).bytes > maxFileBytes)
        throw new ChatFilesTooLarge();

      const backupId = randomUUID();
      const createdAt = new Date(now()).toISOString();
      const setup = await setupArchive(trx, opts, { kdf, keys, backupId, createdAt, withFiles });
      // Written in the same transaction: a backup that fails leaves nothing.
      const stage = new StageWriter(trx);
      const out = new ArchiveWriter((data) => stage.write(data), now());
      try {
        const envelope = {
          kind: 'plimail-backup',
          format: BACKUP_FORMAT,
          backupId,
          encryption: { kdf, aead: 'aes-256-gcm', file: ARCHIVE_FILE, check: sealCheck(keys, backupId) },
        };
        await out.add('manifest.json', Buffer.from(JSON.stringify(envelope), 'utf8'));
        await out.add(ARCHIVE_FILE, setup.sealed);
        setup.sealed = Buffer.alloc(0);
        const chat = await writeChat(
          trx,
          out,
          { keys, backupId },
          {
            files: withFiles,
            includeSecrets: opts.includeSecrets,
            types: await columnTypes(trx),
            onPart: () => {
              if (stage.size > maxFileBytes) throw new ChatFilesTooLarge();
            },
          },
        );
        await out.end();
        const warnings = [...setup.warnings];
        if (setup.counts.chatOrg) {
          if (!withFiles && chat.missingFiles > 0) {
            warnings.unshift({
              code: 'chat_no_files',
              message: `The files of the team chat are not in this backup (${chat.missingFiles}): after a restore their messages only say their names.`,
            });
          }
          warnings.unshift(
            opts.includeSecrets
              ? {
                  code: 'chat_included',
                  message:
                    'The team chat is in this backup, private conversations included: whoever has the file and its passphrase can read all of it.',
                }
              : {
                  code: 'chat_private_left_out',
                  message:
                    'The channels of the team chat are in this backup, not the private conversations: only a backup with secrets holds them.',
                },
          );
        }
        return {
          file: await stage.end(),
          contentBytes: setup.contentBytes,
          backupId,
          createdAt,
          counts: { ...setup.counts, ...chat.counts },
          warnings,
        };
      } finally {
        out.close();
      }
    });
}

type SetupArchive = {
  /** The archive of the records but the streamed ones, encrypted. */
  sealed: Buffer;
  contentBytes: number;
  counts: Record<string, number>;
  warnings: Warning[];
};

/** The archive of everything but the streamed part, held in memory: signed, packed, encrypted. */
async function setupArchive(
  trx: Database,
  opts: ExportOptions,
  file: { kdf: Kdf; keys: BackupKeys; backupId: string; createdAt: string; withFiles: boolean },
): Promise<SetupArchive> {
  const { kdf, keys, backupId, createdAt } = file;
  const collected = await collect(trx, opts);
  const entries: Array<{ path: string; data: Buffer }> = [];
  const entities: Record<string, { file: string; count: number; sha256: string }> = {};
  for (const entity of ENTITIES) {
    const lines = collected.lines.get(entity) ?? [];
    const data = linesFile(lines);
    // Written: the text would stay in memory beside the file until the end.
    collected.lines.delete(entity);
    const file = `data/${entity}.jsonl`;
    entities[entity] = { file, count: lines.length, sha256: sha256Hex(data) };
    entries.push({ path: file, data });
  }
  const files = collected.files.map((f) => ({
    path: f.path,
    size: f.data.length,
    sha256: sha256Hex(f.data),
  }));

  const manifest: Record<string, unknown> = {
    kind: 'plimail-backup',
    format: BACKUP_CONTENT_FORMAT,
    backupId,
    createdAt,
    app: { name: 'plimail', version: opts.appVersion },
    scope: 'setup',
    entities,
    files,
    includesSecrets: opts.includeSecrets,
    secrets: null,
    excluded: Object.keys(EXCLUDED).sort(),
    // The streamed part beside this archive: a file without it is not whole.
    chat: { files: file.withFiles, private: opts.includeSecrets },
  };
  // The archive is signed with the passphrase, with or without secrets: a file nobody can re-sign
  // cannot be edited, nor stripped of its secrets block to slip edited records through.
  {
    const sealedLines = collected.secrets.map(({ id, value }) =>
      JSON.stringify({ id, ...seal(keys, backupId, id, Buffer.from(JSON.stringify(value), 'utf8')) }),
    );
    const secretsData = Buffer.from(sealedLines.length ? `${sealedLines.join('\n')}\n` : '', 'utf8');
    entries.push({ path: SECRETS_FILE, data: secretsData });
    const block = {
      kdf,
      aead: 'aes-256-gcm',
      file: SECRETS_FILE,
      count: sealedLines.length,
      sha256: sha256Hex(secretsData),
      check: sealCheck(keys, backupId),
      mac: '',
    };
    manifest.secrets = block;
    block.mac = manifestMac(keys, Buffer.from(JSON.stringify(manifest), 'utf8'));
  }
  entries.unshift({ path: 'manifest.json', data: Buffer.from(JSON.stringify(manifest), 'utf8') });
  entries.push(...collected.files);
  const contentBytes = unpackedSize(entries);
  const packed = await packArchive(entries, Date.parse(createdAt));
  entries.length = 0;
  return {
    sealed: sealArchive(keys, backupId, packed),
    contentBytes,
    counts: collected.counts,
    warnings: collected.warnings,
  };
}
