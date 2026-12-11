import { describe, expect, it } from 'vitest';
import { aad, assemble, CHUNK_BYTES, type ChunkRow, chunkRows, DecryptFailed, open, seal } from './sealed.ts';

const KEY = '00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff';
const OTHER = 'ff'.repeat(32);
const row = {
  id: '11111111-1111-4111-8111-111111111111',
  user_id: '22222222-2222-4222-8222-222222222222',
  version: 1,
};

// Written once by the old backend's encryptBytes (purpose 'scheduled-send') for `row`, to prove that
// messages scheduled before the switch can still be read and sent.
const OLD = {
  payload:
    '014f18767af3979260149f9c2dc31b71dcf5d5ab35a3b86110a9e699a779836c212efb16442c18af007c9321a98e2bfee517d93d9137d46c2069a96307ce44360d80915e618b468e7c4e3de85f7d05e95e3b2621a026f42d5e8cbc26a8f9242fda9689c817e50fb6e5207cf698b18ed9c8e41c3b420ec98dab836975b0054f31a6c9f50a2b609115115f25b374b1c0b26fe69e30b34d4e6898e9210c2d460179c082e9c6caededd696930e3e245d7e04a6c5f16c80af0b5c3e3269507b405d36d54a04533e42cae616c6271ab643824c1897ded1825e6f65f61f24cca80755377b',
  summary:
    '0156edae51cfcea7977b67c19e655355d50a23d953f6f7b38f5442e80906961bc67a2a76e24396e04ac64a8da5d27a058c87a62ed1ca817577f93226521c93dbfdeaed280961c7416ebebbc25a9508dd817685b487576f5165eb30ca970d9e44a75c1b637821fd5eadca9d288e2144219398f8b236049ddbef765a6b425457ef02e07ce8c1df3cafb8dc',
  meta: '01a148d60008a3bf034dabad7dfbf4966f2f572f62b0702b0a26232a0ad3cf62794faf3e49a239ebb0ab249d5efd2978c04b54f7be7bd7aae558586939224acacf67183a1b990c15ed4542f754f93e48336a46e1fd943655fb7e95cd5e2cd142db3c753c2bd0917270e5ab8e4914dcea8d793d1628eb1de58754e3df8d63aafa92b5651283192e6290f27c7853b890e9dec4bc0982fb65b3fce44f634f0d020de4e99562f55ea14a7bfde0a4be274a9cfc6cca1fe5476d7864a4d9da8fb8d2b59207b71b',
  chunk: '01f5d081d76774c4f3255ebedf3ea845045cf489d2b1be5b9438ee4c00f453650f2b',
};
const hex = (s: string) => Buffer.from(s, 'hex');

describe('stored format of the old backend', () => {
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
