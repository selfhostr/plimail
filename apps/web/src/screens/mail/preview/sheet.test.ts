import { deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';
import { parseCsv } from './csv.ts';
import { csvTable, MAX_COLS, MAX_ROWS, tableOf, workbookTables } from './sheet.ts';
import { listZip, readZipEntry } from './zip.ts';
import { makeZip } from './zipFixture.ts';

const enc = (s: string) => new TextEncoder().encode(s);

describe('parseCsv', () => {
  it('reads quotes, doubled quotes and line breaks inside a quoted field', () => {
    expect(parseCsv('a,b\r\n"x, y","say ""hi""\nthere"\n').rows).toEqual([
      ['a', 'b'],
      ['x, y', 'say "hi"\nthere'],
    ]);
  });

  it('guesses the delimiter and keeps values as written', () => {
    expect(parseCsv('code;qté\n007;1e3\n').rows).toEqual([
      ['code', 'qté'],
      ['007', '1e3'],
    ]);
    expect(parseCsv('a\tb\n1\t2').rows[1]).toEqual(['1', '2']);
  });

  it('counts the rows it does not keep', () => {
    const r = parseCsv('a\nb\nc\nd', 2);
    expect(r.rows).toHaveLength(2);
    expect(r.totalRows).toBe(4);
  });

  it('skips a BOM and a final empty line', () => {
    expect(parseCsv('﻿a,b\n').rows).toEqual([['a', 'b']]);
  });
});

describe('table model', () => {
  it('caps rows and columns and keeps the real size', () => {
    const rows = Array.from({ length: MAX_ROWS + 5 }, (_, r) =>
      Array.from({ length: MAX_COLS + 3 }, (_, c) => `${r}:${c}`),
    );
    const t = tableOf('S', rows);
    expect(t.rows).toHaveLength(MAX_ROWS);
    expect(t.rows[0]).toHaveLength(MAX_COLS);
    expect(t.totalRows).toBe(MAX_ROWS + 5);
    expect(t.totalCols).toBe(MAX_COLS + 3);
  });

  it('turns cells into text and cuts a huge one', () => {
    const t = tableOf('S', [[1, null, undefined, true, 'x'.repeat(5000)]]);
    expect(t.rows[0]?.slice(0, 4)).toEqual(['1', '', '', 'true']);
    expect(t.rows[0]?.[4]?.length).toBe(1001);
  });

  it('reads a CSV in Windows-1252', () => {
    expect(csvTable(new Uint8Array([0x6e, 0x6f, 0x6d, 0x3b, 0xe9])).rows).toEqual([['nom', 'é']]);
    expect(csvTable(enc('a,b\n1,2')).totalRows).toBe(2);
  });
});

describe('workbookTables', () => {
  const book = (sheets: Record<string, unknown[][]>) => {
    const wb = XLSX.utils.book_new();
    for (const [name, rows] of Object.entries(sheets))
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), name);
    return new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer);
  };

  const filesOf = async (zip: Uint8Array) => {
    const files: Record<string, string> = {};
    for (const e of listZip(zip))
      files[e.name] = new TextDecoder().decode(await readZipEntry(zip, e, 1_000_000));
    return files;
  };

  it('reads every sheet with formatted text', async () => {
    const tables = await workbookTables(
      book({
        Ventes: [
          ['Produit', 'Prix'],
          ['Thé', 12.5],
        ],
        Notes: [['a']],
      }),
    );
    expect(tables.map((t) => t.name)).toEqual(['Ventes', 'Notes']);
    expect(tables[0]?.rows).toEqual([
      ['Produit', 'Prix'],
      ['Thé', '12.5'],
    ]);
  });

  it('stops at the row cap and reports the full size', async () => {
    const rows = Array.from({ length: MAX_ROWS + 50 }, (_, i) => [i]);
    const [t] = await workbookTables(book({ Big: rows }));
    expect(t?.rows).toHaveLength(MAX_ROWS);
    expect(t?.totalRows).toBe(MAX_ROWS + 50);
  });

  it('refuses a small workbook that unfolds to too much', async () => {
    const files = await filesOf(book({ A: [['a']] }));
    expect(await workbookTables(makeZip(files, { deflate: deflateRawSync }))).toHaveLength(1);
    files['xl/sharedStrings.xml'] = `<sst>${'<si><t>a</t></si>'.repeat(3_000_000)}</sst>`;
    const bomb = makeZip(files, { deflate: deflateRawSync });
    expect(bomb.length).toBeLessThan(400_000);
    await expect(workbookTables(bomb)).rejects.toThrow('too large');
  });

  it('refuses a workbook packed inside another', async () => {
    const inner = new TextDecoder('latin1').decode(book({ A: [['a']] }));
    for (const name of ['Index.zip', 'Index\u0001.zip', 'Index/Document.iwa'])
      await expect(workbookTables(makeZip({ [name]: inner })), name).rejects.toThrow('not a workbook');
  });

  it('reads the shown columns only, and still tells the real width', async () => {
    const files = await filesOf(book({ A: [['a']], B: [['a']], C: [['a']], D: [['a']] }));
    const rows = Array.from(
      { length: MAX_ROWS },
      (_, i) => `<row r="${i + 1}"><c r="A${i + 1}"><v>1</v></c></row>`,
    );
    rows[0] = '<row r="1"><c r="A1"><v>7</v></c><c r="XFD1"><v>9</v></c></row>';
    for (let i = 1; i <= 4; i++)
      files[`xl/worksheets/sheet${i}.xml`] =
        `<worksheet><dimension ref="A1:XFD${MAX_ROWS}"/><sheetData>${rows.join('')}</sheetData></worksheet>`;
    const file = makeZip(files, { deflate: deflateRawSync });
    const started = performance.now();
    const tables = await workbookTables(file);
    expect(performance.now() - started).toBeLessThan(2_000);
    expect(tables[0]).toMatchObject({ totalRows: MAX_ROWS, totalCols: 16_384 });
    expect(tables[0]?.rows[0]).toHaveLength(MAX_COLS);
    expect(tables[0]?.rows[0]?.[0]).toBe('7');
  });
});
