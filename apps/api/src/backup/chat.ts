// The streamed part of a backup: the messages of the team chat and what hangs from them, files included
// (specs/api/admin.md#backup-team-chat). It may be far larger than the memory of the server, so it is sealed in parts of
// about a megabyte, `chat/<n>.enc`, each made and opened by itself; a file goes in slices, on the way out as on the way in.
import { promisify } from 'node:util';
import { constants, deflateRaw, inflateRaw } from 'node:zlib';
import { BackupRecord } from '@plimail/contract';
import type { Database } from '@plimail/core';
import { type RawBuilder, sql } from 'kysely';
import { BackupFileError } from './archive.ts';
import { type BackupKeys, openArchive, SEAL_BYTES, sealArchive } from './crypto.ts';
import type { ArchiveWriter } from './stream.ts';
import {
  type ColumnTypes,
  carried,
  exactColumn,
  RECORD_BY_KIND,
  type RecordSpec,
  type Row,
  SHARED_CONVERSATIONS,
  STREAMED_RECORDS,
} from './tables.ts';

const deflate = promisify(deflateRaw);
const inflate = promisify(inflateRaw);

const MIB = 1024 * 1024;
const ROWS = 200;
/** Lines go to a part once they are this long together. */
const LINES_BYTES = 512 * 1024;
const LINE_MAX_BYTES = 4 * MIB;
const SLICE_BYTES = MIB;
/** What a part may open to. */
const PART_MAX_BYTES = 8 * MIB;
/** The largest entry a reader takes: a part that did not compress at all. */
export const CHAT_ENTRY_MAX_BYTES = PART_MAX_BYTES + SEAL_BYTES + 1;
/** The largest file `CHAT_ATTACHMENT_MAX_BYTES` can allow (config.ts). */
const CHAT_FILE_MAX_BYTES = 100 * MIB;

/** The first byte of an opened part. */
const RECORDS_PART = 1;
const BYTES_PART = 2;
const END_PART = 3;

export const chatEntryPath = (n: number) => `chat/${String(n).padStart(8, '0')}.enc`;
export const isChatEntry = (path: string) => /^chat\/\d{8}\.enc$/.test(path);
const partId = (n: number) => `chat:${n}`;

const streamedBytes = (r: RecordSpec) =>
  Object.entries(r.columns).find(([, c]) => c !== true && c.bytes)?.[0];

const lineValue = (v: unknown) => (v instanceof Date ? v.toISOString() : v);

/** A streamed record as it is restored: its line, then, when `size` is not 0, that many bytes in slices. */
export type StreamedRow = { spec: RecordSpec; row: Row; size: number };
export type StreamedItem = StreamedRow | { slice: Buffer };

/** The highest number a message may have: from there on the server still has numbers for as long as it runs. */
const SEQ_MAX = 1e15;
/**
 * What the records of a file may open to, all together: a real one is far below (its ids do not compress), and one made
 * to keep the server busy is stopped. Under the floor any ratio is taken.
 */
export const RECORDS_LIMIT = { ratio: 200, floor: 1024 * MIB };

/** The files of the conversations: how many, and their bytes. */
export async function chatFilesSize(
  db: Database,
  withPrivate = true,
): Promise<{ files: number; bytes: number }> {
  const { rows } = await sql<{ n: string; bytes: string }>`
    SELECT count(*)::text AS n, coalesce(sum(octet_length(data)), 0)::text AS bytes FROM chat_attachments
    WHERE message_id IS NOT NULL AND octet_length(data) > 0
      AND (${withPrivate} OR conversation_id IN (${sql.raw(SHARED_CONVERSATIONS)}))`.execute(db);
  return { files: Number(rows[0]?.n ?? 0), bytes: Number(rows[0]?.bytes ?? 0) };
}

/** The rows of a table, a few at a time in the order of its key. */
async function* rowsOf(
  db: Database,
  r: RecordSpec,
  types: ColumnTypes,
  withPrivate: boolean,
): AsyncGenerator<Row> {
  const typeOf = (c: string) => types.get(r.table)?.get(c) ?? 'text';
  const bytes = streamedBytes(r);
  const cols = sql.join(
    Object.keys(r.columns).map((c): RawBuilder<unknown> => {
      if (c === bytes) return sql`octet_length(${sql.ref(c)}) AS ${sql.ref(c)}`;
      return exactColumn(r, c, types);
    }),
  );
  const key = sql.join(r.key.map((c) => sql.ref(c)));
  const where = sql.raw(carried(r, withPrivate));
  let last: Row | null = null;
  for (;;) {
    const after: RawBuilder<unknown> = last
      ? sql`AND (${key}) > (${sql.join(r.key.map((c) => sql`${last?.[c]}::${sql.raw(typeOf(c))}`))})`
      : sql``;
    const { rows }: { rows: Row[] } = await sql<Row>`
      SELECT ${cols} FROM ${sql.table(r.table)} WHERE ${where} ${after} ORDER BY ${key} LIMIT ${ROWS}`.execute(
      db,
    );
    yield* rows;
    if (rows.length < ROWS) return;
    last = rows[rows.length - 1] as Row;
  }
}

export type ChatExport = { counts: Record<string, number>; missingFiles: number };

/** Writes the streamed part into the file. `db` is the transaction whose snapshot the whole backup is read in. */
export async function writeChat(
  db: Database,
  out: ArchiveWriter,
  seal: { keys: BackupKeys; backupId: string },
  opts: { files: boolean; includeSecrets: boolean; types: ColumnTypes; onPart?: () => void },
): Promise<ChatExport> {
  const counts: Record<string, number> = {};
  let missingFiles = 0;
  let n = 0;
  const part = async (kind: number, data: Uint8Array) => {
    n++;
    const clear = Buffer.concat([Buffer.from([kind]), data]);
    await out.add(chatEntryPath(n), sealArchive(seal.keys, seal.backupId, clear, partId(n)));
    opts.onPart?.();
  };
  let lines: string[] = [];
  let length = 0;
  const flush = async () => {
    if (lines.length === 0) return;
    const text = Buffer.from(`${lines.join('\n')}\n`, 'utf8');
    lines = [];
    length = 0;
    await part(RECORDS_PART, await deflate(text));
  };
  for (const r of STREAMED_RECORDS) {
    const bytes = streamedBytes(r);
    counts[r.kind] = 0;
    for await (const row of rowsOf(db, r, opts.types, opts.includeSecrets)) {
      const data: Row = Object.fromEntries(Object.entries(row).map(([c, v]) => [c, lineValue(v)]));
      let follows = 0;
      if (bytes) {
        const there = Number(row[bytes] ?? 0);
        if (there > 0 && opts.files) follows = there;
        else missingFiles++;
        data[bytes] = follows > 0 ? { $stream: follows } : null;
        // What is said of it is what is there: a restore refuses anything else.
        if (there > 0) data.size = String(there);
      }
      r.onExport?.(data, opts.includeSecrets);
      // A hole in the numbers would tell how much was written in private, and when.
      if (r.identity && !opts.includeSecrets) data[r.identity] = String((counts[r.kind] ?? 0) + 1);
      const line = JSON.stringify({ kind: r.kind, v: r.v, data });
      const size = Buffer.byteLength(line);
      if (size > LINE_MAX_BYTES) throw new Error(`a ${r.kind} row is larger than a backup line may be`);
      lines.push(line);
      length += size + 1;
      counts[r.kind] = (counts[r.kind] ?? 0) + 1;
      if (follows > 0 || length >= LINES_BYTES) await flush();
      for (let at = 0; bytes && at < follows; ) {
        const { rows } = await sql<{ slice: Uint8Array }>`
          SELECT substring(${sql.ref(bytes)} FROM ${at + 1}::int FOR ${SLICE_BYTES}::int) AS slice
          FROM ${sql.table(r.table)} WHERE id = ${String(row.id)}::uuid`.execute(db);
        const slice = rows[0]?.slice;
        if (!slice?.byteLength) throw new Error('a chat file ended before its size');
        await part(BYTES_PART, slice);
        at += slice.byteLength;
      }
    }
  }
  await flush();
  await part(END_PART, Buffer.from(JSON.stringify({ counts }), 'utf8'));
  return { counts, missingFiles };
}

const invalid = (message: string) => new BackupFileError('invalid_backup', message);

function parseLine(text: string): StreamedRow {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw invalid('A line of the team chat is not valid JSON.');
  }
  const rec = BackupRecord.safeParse(json);
  if (!rec.success) throw invalid('A line of the team chat is not a backup record.');
  const spec = RECORD_BY_KIND.get(rec.data.kind);
  if (!spec?.streamed) throw invalid(`The team chat holds an unknown record kind: ${rec.data.kind}.`);
  if (rec.data.v > spec.v) {
    throw new BackupFileError('unsupported_format', `A ${spec.kind} record is newer than this server reads.`);
  }
  for (const col of Object.keys(rec.data.data)) {
    if (!(col in spec.columns)) throw invalid(`A ${spec.kind} record has an unknown field: ${col}.`);
  }
  checkRow(spec, rec.data.data);
  return { spec, row: rec.data.data, size: 0 };
}

/** What the database would take and the server or a reader should not. */
function checkRow(spec: RecordSpec, row: Row): void {
  if (spec.identity) {
    const n = Number(row[spec.identity]);
    if (!/^\d+$/.test(String(row[spec.identity])) || n < 1 || n > SEQ_MAX)
      throw invalid(`A ${spec.kind} record has no valid number.`);
  }
  // The address a reader opens with a click: never a script.
  const web = (v: unknown) => /^https?:\/\//i.test(String(v));
  if (spec.kind === 'chatLinkPreview' && !(web(row.url) && (row.image_url == null || web(row.image_url))))
    throw invalid('A link preview of the team chat is not of a web page.');
}

/** The bytes a record says will follow it: 0 for none. */
function announced(rec: StreamedRow): number {
  const col = streamedBytes(rec.spec);
  if (!col) return 0;
  const v = rec.row[col];
  if (v === null || v === undefined) return 0;
  const size = (v as { $stream?: unknown }).$stream;
  if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 1 || size > CHAT_FILE_MAX_BYTES)
    throw invalid(`A ${rec.spec.kind} record holds a file of no valid size.`);
  // The size is what a download announces and what an organisation is counted.
  if (Number(rec.row.size) !== size)
    throw invalid(`A ${rec.spec.kind} record lies about the size of its file.`);
  return size;
}

/**
 * The streamed records of a file, from its `chat/` entries in order. Refuses a part that does not open, is out of its
 * place or missing, and an end whose counts are not those of the records. Returns the counts.
 */
export async function* readChat(
  entries: AsyncIterable<{ path: string; data: Buffer }>,
  keys: BackupKeys,
  backupId: string,
  limit = RECORDS_LIMIT,
): AsyncGenerator<StreamedItem, Record<string, number>, undefined> {
  const counts: Record<string, number> = Object.fromEntries(STREAMED_RECORDS.map((r) => [r.kind, 0]));
  let n = 0;
  let ended = false;
  /** The bytes still to come of the last record. */
  let left = 0;
  let packed = 0;
  let opened = 0;
  let order = 0;
  for await (const { path, data } of entries) {
    n++;
    if (ended || path !== chatEntryPath(n))
      throw invalid('A part of the team chat is missing or out of its place.');
    const clear = openArchive(keys, backupId, data, partId(n));
    if (!clear?.length)
      throw new BackupFileError(
        'tampered',
        'A part of the team chat does not open: it was changed or damaged.',
      );
    const kind = clear[0];
    const body = clear.subarray(1);
    if (kind === BYTES_PART) {
      if (body.length > left || body.length === 0) throw invalid('The team chat holds bytes of no file.');
      left -= body.length;
      yield { slice: body };
      continue;
    }
    if (left > 0) throw invalid('A file of the team chat is cut short.');
    if (kind === END_PART) {
      let end: { counts?: Record<string, unknown> } | null = null;
      try {
        end = JSON.parse(body.toString('utf8'));
      } catch {
        end = null;
      }
      const said = end?.counts;
      if (!said || Object.keys(counts).some((k) => said[k] !== undefined && said[k] !== counts[k]))
        throw invalid('The team chat does not hold the records it counts.');
      ended = true;
      continue;
    }
    if (kind !== RECORDS_PART) throw invalid('The team chat holds a part of an unknown kind.');
    let text: Buffer;
    try {
      text = await inflate(body, { maxOutputLength: PART_MAX_BYTES, finishFlush: constants.Z_FINISH });
    } catch {
      throw invalid('A part of the team chat cannot be read.');
    }
    packed += body.length;
    opened += text.length;
    if (opened > limit.floor && opened > packed * limit.ratio)
      throw new BackupFileError('too_large', 'The team chat unpacks to more than this server accepts.');
    for (let start = 0; start < text.length; ) {
      let stop = text.indexOf(0x0a, start);
      if (stop === -1) stop = text.length;
      if (left > 0) throw invalid('A file of the team chat does not follow its record.');
      const rec = parseLine(text.toString('utf8', start, stop));
      start = stop + 1;
      const place = STREAMED_RECORDS.indexOf(rec.spec);
      if (place < order) throw invalid('The records of the team chat are out of order.');
      order = place;
      counts[rec.spec.kind] = (counts[rec.spec.kind] ?? 0) + 1;
      left = announced(rec);
      yield { ...rec, size: left };
    }
  }
  if (!ended) throw invalid('The team chat of the backup is cut short.');
  return counts;
}
