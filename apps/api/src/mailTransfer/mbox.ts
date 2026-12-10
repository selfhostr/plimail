// One message of a folder export (specs/api/mail-transfer.md#mailtransferexport) as an mboxrd entry: the
// `From ` separator line, the message with LF line ends and its `From ` lines quoted, then a blank line.
// The import of the web reads it back as it is (mboxo and mboxrd, `>From ` unquoted). Pure: no IMAP, no database.

const LF = 10;
const CR = 13;

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** `asctime` in UTC, as the separator line carries it: `Mon Dec  1 10:00:00 2026`. */
export function asctime(d: Date): string {
  const two = (n: number) => String(n).padStart(2, '0');
  return `${DAYS[d.getUTCDay()]} ${MONTHS[d.getUTCMonth()]} ${String(d.getUTCDate()).padStart(2, ' ')} ${two(
    d.getUTCHours(),
  )}:${two(d.getUTCMinutes())}:${two(d.getUTCSeconds())} ${d.getUTCFullYear()}`;
}

export type EntryFlags = { seen: boolean; answered: boolean; flagged: boolean };

/** CRLF become LF; a lone CR stays. */
function toLf(bytes: Uint8Array): Buffer {
  const src = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pairs = 0;
  for (let i = 0; i + 1 < src.length; i++) if (src[i] === CR && src[i + 1] === LF) pairs++;
  if (pairs === 0) return src;
  const out = Buffer.allocUnsafe(src.length - pairs);
  let at = 0;
  for (let i = 0; i < src.length; i++) {
    if (src[i] === CR && src[i + 1] === LF) continue;
    out[at++] = src[i] as number;
  }
  return out;
}

/** `Status` and `X-Status`, read back by the import, unless the message already carries either. */
function statusLines(head: string, flags: EntryFlags): string {
  if (/^(x-)?status:/im.test(head)) return '';
  let lines = `Status: ${flags.seen ? 'RO' : 'O'}\n`;
  const x = `${flags.answered ? 'A' : ''}${flags.flagged ? 'F' : ''}`;
  if (x) lines += `X-Status: ${x}\n`;
  return lines;
}

/**
 * The entry for one message. Latin-1 keeps every byte as it is: a message is not always UTF-8, and only the
 * ASCII `From ` and header names are looked at.
 */
export function mboxEntry(raw: Uint8Array, date: Date, flags: EntryFlags): Buffer {
  const text = toLf(raw).toString('latin1');
  const end = text.indexOf('\n\n');
  const head = end === -1 ? text : text.slice(0, end);
  // mboxrd: any line that is `From ` after zero or more `>` gets one more `>`, so the reader can undo it.
  const body = (statusLines(head, flags) + text).replace(/^(>*From )/gm, '>$1');
  const tail = body.endsWith('\n') ? '\n' : '\n\n';
  return Buffer.from(`From MAILER-DAEMON ${asctime(date)}\n${body}${tail}`, 'latin1');
}

/** `Archive-2026-12-10.mbox`: the folder path without separators or control characters, at most 60 characters. */
export function exportFileName(folder: string, now: Date): string {
  const base =
    folder
      .replace(/[\\/.]+/g, '-')
      .replace(/["*:<>?|]+/g, '')
      .split('')
      .filter((ch) => ch.charCodeAt(0) > 0x1f && ch.charCodeAt(0) !== 0x7f)
      .join('')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'mails';
  return `${base}-${now.toISOString().slice(0, 10)}.mbox`;
}
