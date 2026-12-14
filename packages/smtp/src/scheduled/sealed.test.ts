import { describe, expect, it } from 'vitest';
import { aad, assemble, CHUNK_BYTES, type ChunkRow, chunkRows, DecryptFailed, open, seal } from './sealed.ts';

const KEY = '00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff';
const OTHER = 'ff'.repeat(32);
const row = {
  id: '11111111-1111-4111-8111-111111111111',
  user_id: '22222222-2222-4222-8222-222222222222',
  version: 1,
};

// Written once with encryptBytes (purpose 'scheduled-send') for `row`, to pin the stored format so that
// messages scheduled by an earlier version can still be read and sent.
const OLD = {
  payload:
    '014f18767af3979260149f9c2d17a9ae9a98e4400a3174511c39cafa429789ccbe45387a7abce570dbb348024fe29d4fcaf870bd7fa03a48edfb245dbb67ef00b246cd705ed41669f094e2344f5da82f9973298121acf36f88c90399dfcd08e346821ecb60db22323186478297ccfc1ca451b1a4fe490d13d9eb21548d7aff02c78b03a731addafd4d1ee118bef31c703ae531be338694e6489aaf8d4b875d958c85f00fdcc9c3766f12f7c9e3a007513d4fe4e2b39c813acd6d8059823c677ffa14f19409bfe36846b89674dc96309d0e2395e2bad12925fe2511bf926071d89f',
  summary:
    '0156edae51cfcea7977b67c19ed3f113c67a1cfb75d1d3fd1d6334f22eaec0224c1d2c2787c0230534a4c9672d4815dae01110206ce3fd20c5be36bc99428f8239a0ec71928a19ea387f8e267cee40c4022368eb8ca9cc942cdb9620a15c59090f531c768fa15aad0dd1bc7e9b91dd0f58e4ca52d5595bc659770ee913e3d96d79213408caf70444f22d',
  meta: '01a148d60008a3bf034dabad7ded3e0ecc670052a67e13fb31da9c4d9f68d5f80293fd5d5126deedb99d2922785e61e1892662ef8d313b3043f6df2625f4121fab8407eccab76f08138d76264ad4dcc40e747c3b01d5ac87104ee60fe5b1f8f3e5585c58b87332b8c7deab77a95f4ae58ff939026b30fc06b350a9ebd61edd7882a2aa53bf3f7bc305d21841e3a894132e30721f9841bc1cb4d0768893460dadb02bd9c5683614fd37a56f4653724532a8c8687ad8b1f407f511cbd617d41fa7fac23816',
  chunk: '01f5d081d76774c4f3255ebedf7d4a99dfac2018cb0accc3502bad779c68b7f4b4df',
};
const hex = (s: string) => Buffer.from(s, 'hex');

describe('stored format', () => {
  it('reads its payload and summary', () => {
    expect(open(hex(OLD.payload), KEY, aad.payload(row))).toMatchObject({
      v: 1,
      messageId: '<abc@example.test>',
      to: ['bob@example.test'],
      subject: 'Hello',
    });
    expect(open(hex(OLD.summary), KEY, aad.summary(row))).toMatchObject({
      subject: 'Hello',
      attachmentCount: 1,
    });
  });

  it('reads its attachment chunks', () => {
    const rows: ChunkRow[] = [
      { attachment_index: 0, chunk_index: 0, meta_enc: hex(OLD.meta), data_enc: hex(OLD.chunk) },
    ];
    const [att] = assemble(row, rows, KEY);
    expect(att?.meta).toMatchObject({ filename: 'a.txt', kind: 'upload', size: 5 });
    expect(att?.content.toString()).toBe('hello');
  });

  it('refuses it under another key, row, user or version', () => {
    expect(open(hex(OLD.payload), OTHER, aad.payload(row))).toBeNull();
    expect(open(hex(OLD.payload), KEY, aad.payload({ ...row, version: 2 }))).toBeNull();
    expect(open(hex(OLD.payload), KEY, aad.summary(row))).toBeNull();
    expect(open(hex(OLD.payload), KEY, aad.payload({ ...row, user_id: row.id }))).toBeNull();
  });
});

describe('chunks', () => {
  it('cuts attachments into 1 MiB chunks and puts them back together', () => {
    const big = Buffer.alloc(CHUNK_BYTES * 2 + 10, 7);
    const rows = chunkRows(
      row.id,
      3,
      [
        { filename: 'big.bin', content: big },
        { filename: 'empty', content: Buffer.alloc(0) },
      ],
      KEY,
    );
    expect(rows.map((r) => [r.attachment_index, r.chunk_index, r.meta_enc !== null])).toEqual([
      [0, 0, true],
      [0, 1, false],
      [0, 2, false],
      [1, 0, true],
    ]);
    const back = assemble({ ...row, version: 3 }, rows, KEY);
    expect(back[0]?.content.equals(big)).toBe(true);
    expect(back[1]?.content.length).toBe(0);
  });

  it('keeps the Content-ID of an inline image of the quote with its meta', () => {
    const rows = chunkRows(
      row.id,
      1,
      [
        {
          filename: 'logo.png',
          content: Buffer.from('png'),
          disposition: 'inline',
          cid: 'logo@x',
          kind: 'forwarded',
        },
        { filename: 'f.pdf', content: Buffer.from('pdf'), kind: 'forwarded' },
      ],
      KEY,
    );
    const back = assemble(row, rows, KEY);
    expect(back.map((a) => [a.meta.disposition, a.meta.cid])).toEqual([
      ['inline', 'logo@x'],
      [null, undefined],
    ]);
  });

  it('fails on a missing, moved or foreign chunk', () => {
    const content = Buffer.alloc(CHUNK_BYTES + 1, 1);
    const rows = chunkRows(row.id, 1, [{ filename: 'f', content }], KEY);
    expect(() => assemble(row, rows.slice(0, 1), KEY)).toThrow(DecryptFailed);
    const [a, b] = rows;
    if (!a || !b) throw new Error('expected two chunks');
    const swapped = [
      { ...a, data_enc: b.data_enc },
      { ...b, data_enc: a.data_enc },
    ];
    expect(() => assemble(row, swapped, KEY)).toThrow(DecryptFailed);
    expect(() => assemble({ ...row, version: 2 }, rows, KEY)).toThrow(DecryptFailed);
    expect(() =>
      assemble(
        row,
        rows.map((r) => ({ ...r, attachment_index: 1 })),
        KEY,
      ),
    ).toThrow(DecryptFailed);
  });

  it('round-trips a sealed value', () => {
    expect(open(seal({ a: 1 }, KEY, aad.result(row)), KEY, aad.result(row))).toEqual({ a: 1 });
    expect(open(null, KEY, 'x')).toBeNull();
  });
});
