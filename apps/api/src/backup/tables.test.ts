// Every table and column of the schema has a backup decision: carried (tables.ts RECORDS) or excluded with
// a reason. A migration that adds one fails here until its author decides.
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { packArchive, unpackArchive, validArchivePath } from './archive.ts';
import { columnTypes, EXCLUDED, RECORDS, unclassified } from './tables.ts';

let t: TestDb;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t.close();
});

describe('backup classification', () => {
  it('classifies every table and column of the schema', async () => {
    expect(unclassified(await columnTypes(t.db))).toEqual([]);
  });

  it('names only tables and columns that exist, each table once', async () => {
    const types = await columnTypes(t.db);
    const carried = RECORDS.map((r) => r.table);
    expect(new Set(carried).size).toBe(carried.length);
    for (const r of RECORDS) {
      const cols = types.get(r.table);
      expect(cols, r.table).toBeDefined();
      for (const c of [...Object.keys(r.columns), ...Object.keys(r.dropped ?? {})]) {
        expect(cols?.has(c), `${r.table}.${c}`).toBe(true);
      }
      expect(r.table in EXCLUDED, r.table).toBe(false);
    }
    for (const table of Object.keys(EXCLUDED)) expect(types.has(table), table).toBe(true);
  });

  it('fails on a table or a column nobody classified', async () => {
    await sql`CREATE TABLE backup_probe (id int)`.execute(t.db);
    await sql`ALTER TABLE users ADD COLUMN backup_probe text`.execute(t.db);
    try {
      expect(unclassified(await columnTypes(t.db))).toEqual(['backup_probe', 'users.backup_probe']);
    } finally {
      await sql`DROP TABLE backup_probe`.execute(t.db);
      await sql`ALTER TABLE users DROP COLUMN backup_probe`.execute(t.db);
    }
  });
});

describe('backup archive', () => {
  it('round-trips regular files', async () => {
    const files = [
      { path: 'manifest.json', data: Buffer.from('{}') },
      { path: 'data/users.jsonl', data: Buffer.alloc(1500, 0x61) },
      { path: 'files/signatureimage/x', data: Buffer.alloc(0) },
    ];
    const out = await unpackArchive(await packArchive(files));
    expect([...out.keys()]).toEqual(files.map((f) => f.path));
    expect(out.get('data/users.jsonl')).toEqual(files[1]?.data);
  });

  it('refuses unsafe paths, a bomb and a file that is not gzip', async () => {
    for (const p of ['../x', '/etc/passwd', 'a/../b', 'A.json', 'a//b', '.hidden'])
      expect(validArchivePath(p), p).toBe(false);
    const bomb = await packArchive([{ path: 'manifest.json', data: Buffer.alloc(8 * 1024 * 1024) }]);
    await expect(unpackArchive(bomb)).rejects.toMatchObject({ code: 'too_large' });
    await expect(unpackArchive(Buffer.from('not gzip'))).rejects.toMatchObject({ code: 'invalid_backup' });
  });

  it('refuses a link entry', async () => {
    const gz = await packArchive([{ path: 'manifest.json', data: Buffer.from('{}') }]);
    const { gunzipSync, gzipSync } = await import('node:zlib');
    const tar = gunzipSync(gz);
    tar[156] = '2'.charCodeAt(0);
    // Fix the checksum so only the type is wrong.
    tar.write('        ', 148, 'ascii');
    let sum = 0;
    for (let i = 0; i < 512; i++) sum += tar[i] as number;
    tar.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 'ascii');
    await expect(unpackArchive(gzipSync(tar))).rejects.toMatchObject({ code: 'invalid_backup' });
  });
});
