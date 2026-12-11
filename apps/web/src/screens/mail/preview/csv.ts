// A small RFC 4180 reader for previewing .csv and .tsv: quoted fields, doubled quotes, line breaks inside quotes,
// the delimiter guessed from the first line. Values stay text, so a leading zero or a long number is shown as written.
export function guessDelimiter(text: string): string {
  const first = text.slice(0, 4096).split(/\r?\n/, 1)[0] ?? '';
  let best = ',';
  let max = 0;
  for (const d of [',', ';', '\t', '|']) {
    const n = first.split(d).length - 1;
    if (n > max) {
      max = n;
      best = d;
    }
  }
  return best;
}

export function parseCsv(
  text: string,
  maxRows = Number.POSITIVE_INFINITY,
): { rows: string[][]; totalRows: number } {
  const delimiter = guessDelimiter(text);
  const rows: string[][] = [];
  let totalRows = 0;
  let row: string[] = [];
  let field = '';
  let quoted = false;
  let started = false;
  const endRow = () => {
    row.push(field);
    totalRows++;
    if (rows.length < maxRows) rows.push(row);
    row = [];
    field = '';
    started = false;
  };
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  for (let i = 0; i < src.length; i++) {
    const c = src[i] as string;
    if (quoted) {
      if (c === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += c;
    } else if (c === '"' && field === '') {
      quoted = true;
      started = true;
    } else if (c === delimiter) {
      row.push(field);
      field = '';
      started = true;
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      endRow();
    } else {
      field += c;
      started = true;
    }
  }
  if (started || field !== '' || row.length) endRow();
  return { rows, totalRows };
}
