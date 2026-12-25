// A backup file on its way out or in, kept in the database a slice at a time (migration 0107_backup_chunks,
// specs/api/admin.md#backup-team-chat): the container has no disk, and the file may be larger than its memory. What is
// kept is the file as it leaves or came: encrypted, but for one made by an old version.
import { createHash, randomUUID } from 'node:crypto';
import type { Database } from '@plimail/core';
import { sql } from 'kysely';

/** Bytes of a row. */
export const STAGE_CHUNK_BYTES = 1024 * 1024;
/** What a process that died left behind; far longer than a download or a restore takes. */
const LEFT_BEHIND_MS = 6 * 3_600_000;

export type StagedFile = { id: string; size: number; sha256: string };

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
    await sql`INSERT INTO backup_chunks (file_id, seq, data)
      VALUES (${this.id}::uuid, ${this.seq}, ${this.held.subarray(0, this.filled)})`.execute(this.db);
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

export async function dropStaged(db: Database, id: string): Promise<void> {
  await sql`DELETE FROM backup_chunks WHERE file_id = ${id}::uuid`.execute(db);
}

/** Deletes what no request will come back for. */
export async function pruneStaged(db: Database, now = Date.now()): Promise<void> {
  await sql`DELETE FROM backup_chunks WHERE created_at < ${new Date(now - LEFT_BEHIND_MS)}`.execute(db);
}
