// The table model of a spreadsheet preview: per sheet, the cells as text, capped in rows and columns, with the
// real size kept so the viewer can say it shows a part. Workbooks (.xlsx, .xls) go through SheetJS, loaded only
// here; CSV has its own small reader (csv.ts), which keeps values as written.
import { parseCsv } from './csv.ts';
import { decodeText } from './decode.ts';
import { listZip, unfoldZip } from './zip.ts';

export const MAX_ROWS = 1000;
export const MAX_COLS = 50;
const MAX_CELL = 1000;

export type SheetTable = {
  name: string;
  rows: string[][];
  /** The size of the sheet in the file, which may be more than `rows` holds. */
  totalRows: number;
  totalCols: number;
};

const cut = (s: string) => (s.length > MAX_CELL ? `${s.slice(0, MAX_CELL)}…` : s);

/** `rows` capped to the viewer's limits; `totalRows` is the sheet's own row count. */
export function tableOf(
  name: string,
  rows: readonly (readonly unknown[])[],
  totalRows = rows.length,
): SheetTable {
  const totalCols = rows.reduce((m, r) => Math.max(m, r.length), 0);
  return {
    name,
    totalRows,
    totalCols,
    rows: rows
      .slice(0, MAX_ROWS)
      .map((r) => r.slice(0, MAX_COLS).map((c) => cut(c == null ? '' : String(c)))),
  };
}

export function csvTable(bytes: Uint8Array, name = 'CSV'): SheetTable {
  const { rows, totalRows } = parseCsv(decodeText(bytes), MAX_ROWS);
  return tableOf(name, rows, totalRows);
}

/** A .xlsx unfolded within the cap of zip.ts, for SheetJS to inflate nothing itself; other formats as they are. */
async function safeWorkbook(bytes: Uint8Array): Promise<Uint8Array> {
  if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) return bytes;
  // Apple's Numbers packs a second level of compression, which SheetJS would unfold without a limit. Its names are
  // compared without these characters.
  const packed = /(^|\/)(index\.zip|[^/]*\.iwa)$/i;
  // biome-ignore lint/suspicious/noControlCharactersInRegex: the ones SheetJS leaves out
  if (listZip(bytes).some((e) => packed.test(e.name.replace(/[\u0000-\u0006!]/g, ''))))
    throw new Error('not a workbook');
  return unfoldZip(bytes);
}

export async function workbookTables(file: Uint8Array): Promise<SheetTable[]> {
  const bytes = await safeWorkbook(file);
  const XLSX = await import('xlsx');
  // `sheetRows` stops the parser a row after the cap; no formulas, styles or HTML are built.
  const wb = XLSX.read(bytes, {
    type: 'array',
    sheetRows: MAX_ROWS + 1,
    dense: true,
    cellFormula: false,
    cellStyles: false,
    cellHTML: false,
    cellNF: false,
  });
  const hidden = new Map((wb.Workbook?.Sheets ?? []).map((s, i) => [wb.SheetNames[i], s.Hidden ?? 0]));
  const names = wb.SheetNames.filter((n) => !hidden.get(n));
  return (names.length ? names : wb.SheetNames).map((name) => {
    const ws = wb.Sheets[name];
    if (!ws) return tableOf(name, []);
    // Only the cells shown: one value in the last column would otherwise fill 16384 of them in each row.
    const shown = XLSX.utils.decode_range(ws['!ref'] ?? 'A1');
    shown.e.r = Math.min(shown.e.r, shown.s.r + MAX_ROWS - 1);
    shown.e.c = Math.min(shown.e.c, shown.s.c + MAX_COLS - 1);
    const rows = XLSX.utils.sheet_to_json<string[]>(ws, {
      header: 1,
      range: shown,
      raw: false,
      blankrows: true,
      defval: '',
    });
    const full = ws['!fullref'] ?? ws['!ref'];
    const range = full ? XLSX.utils.decode_range(full) : null;
    const t = tableOf(name, rows, range ? range.e.r - range.s.r + 1 : rows.length);
    if (range) t.totalCols = Math.max(t.totalCols, range.e.c - range.s.c + 1);
    return t;
  });
}
