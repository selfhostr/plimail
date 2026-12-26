// A backup file on its way out or in, kept in the database a slice at a time (migration 0107_backup_chunks,
// specs/api/admin.md#backup-team-chat): the container has no disk, and the file may be larger than its memory. What is
// kept is the file as it leaves or came: encrypted, but for one made by an old version.
import { createHash, randomUUID } from 'node:crypto';
import type { Database } from '@plimail/core';
import { type RawBuilder, sql } from 'kysely';

/** Bytes of a row. */
export const STAGE_CHUNK_BYTES = 1024 * 1024;
/** A file its process says nothing of for this long was left behind: that process says so every KEEP_MS. */
export const STAGE_STALE_MS = 2 * 60_000;
const KEEP_MS = 20_000;
/** A slice is a megabyte; the pool's own limit is for the queries of a request. */
const WRITE_TIMEOUT = '5min';

export type StagedFile = { id: string; size: number; sha256: string };

/** Runs `work` with more time than a request has; in the transaction of a job, which has lifted the limit itself. */
async function unhurried<T>(db: Database, work: (db: Database) => Promise<T>): Promise<T> {
  if (db.isTransaction) return work(db);
  return db.transaction().execute(async (trx) => {
    await sql`SELECT set_config('statement_timeout', ${WRITE_TIMEOUT}, true)`.execute(trx);
    return work(trx);
  });
}

/** Writes a file into rows of one size. Holds at most one slice. */
export class StageWriter {
  readonly id = randomUUID();
  private readonly db: Database;
  private readonly hash = createHash('sha256');
  private held = Buffer.allocUnsafe(STAGE_CHUNK_BYTES);
  private filled = 0;
  private seq = 0;
  size = 0;

  constructor(db: Database) {
    this.db = db;
  }

  async write(data: Uint8Array): Promise<void> {
    this.hash.update(data);
    this.size += data.byteLength;
    for (let at = 0; at < data.byteLength; ) {
      const part = data.subarray(at, at + STAGE_CHUNK_BYTES - this.filled);
      this.held.set(part, this.filled);
      this.filled += part.byteLength;
      at += part.byteLength;
      if (this.filled === STAGE_CHUNK_BYTES) await this.flush();
    }
  }

  async end(): Promise<StagedFile> {
    if (this.filled > 0) await this.flush();
    return { id: this.id, size: this.size, sha256: this.hash.digest('hex') };
  }

  private async flush(): Promise<void> {
    await unhurried(this.db, (db) =>
      sql`INSERT INTO backup_chunks (file_id, seq, data)
        VALUES (${this.id}::uuid, ${this.seq}, ${this.held.subarray(0, this.filled)})`.execute(db),
    );
    this.seq++;
    this.filled = 0;
  }
}

/** The file, a row at a time, each read when it is asked for. */
export async function* readStaged(db: Database, file: StagedFile): AsyncGenerator<Buffer, void, undefined> {
  let read = 0;
  for (let seq = 0; read < file.size; seq++) {
    const { rows } = await sql<{ data: Uint8Array }>`
      SELECT data FROM backup_chunks WHERE file_id = ${file.id}::uuid AND seq = ${seq}`.execute(db);
    const data = rows[0]?.data;
    // Never ended as if it were whole.
    if (!data) throw new Error('the backup file is gone');
    read += data.byteLength;
    yield Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  }
}

/**
 * The files this process holds. Its own cleaning never takes them: saying that a file is wanted needs a free connection,
 * and a busy server may have none for minutes.
 */
const held = new Set<string>();

/** Says that the file is still wanted, until the returned function is called. */
export function keepStaged(db: Database, id: string): () => void {
  held.add(id);
  const timer = setInterval(() => {
    sql`UPDATE backup_chunks SET seen_at = clock_timestamp() WHERE file_id = ${id}::uuid AND seq = 0`
      .execute(db)
      // Said again in a moment; a file lost for good fails where it is read.
      .catch(() => {});
  }, KEEP_MS);
  timer.unref();
  return () => {
    held.delete(id);
    clearInterval(timer);
  };
}

/**
 * Deletes these files. A DELETE gives the room back only when the autovacuum comes, and the next file would need as much
 * again: when no other file is there the table is emptied instead, which gives it back at once.
 */
async function release(db: Database, these: RawBuilder<unknown>): Promise<void> {
  try {
    await db.transaction().execute(async (trx) => {
      await sql`SELECT set_config('statement_timeout', ${WRITE_TIMEOUT}, true),
        set_config('lock_timeout', '2s', true)`.execute(trx);
      // Nobody writes a slice between the look and the TRUNCATE.
      await sql`LOCK TABLE backup_chunks IN ACCESS EXCLUSIVE MODE`.execute(trx);
      const { rows } = await sql`SELECT 1 FROM backup_chunks WHERE NOT (${these}) LIMIT 1`.execute(trx);
      if (rows.length === 0) await sql`TRUNCATE backup_chunks`.execute(trx);
      else await sql`DELETE FROM backup_chunks WHERE ${these}`.execute(trx);
    });
  } catch (err) {
    // Another process is writing its file.
    if ((err as { code?: unknown }).code !== '55P03') throw err;
    await unhurried(db, (trx) => sql`DELETE FROM backup_chunks WHERE ${these}`.execute(trx));
  }
}

export const dropStaged = (db: Database, id: string): Promise<void> =>
  release(db, sql`file_id = ${id}::uuid`);

/** Deletes the files of processes that died, and only those: another process may be sending or receiving its own. */
export async function pruneStaged(db: Database, staleMs = STAGE_STALE_MS): Promise<void> {
  const { rows } = await sql<{ id: string }>`
    SELECT file_id AS id FROM backup_chunks GROUP BY file_id
    HAVING max(seen_at) < clock_timestamp() - make_interval(secs => ${staleMs / 1000})`.execute(db);
  const left = rows.map((r) => r.id).filter((id) => !held.has(id));
  if (left.length > 0) await release(db, sql`file_id = ANY(${left}::uuid[])`);
}

/** The disk of the database is full. */
export const isDiskFull = (err: unknown): boolean => (err as { code?: unknown } | null)?.code === '53100';
