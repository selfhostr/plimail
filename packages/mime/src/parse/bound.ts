// The header block of a stranger's mail, cut to a size a reader can afford. The server reads it on its only thread as
// soon as the mail arrives, through several parsers (ours and libraries): one of them reading a long field again and
// again froze the whole process. Whatever a parser does, it now does it on little.

/** Room for any real field: a Received line, an Authentication-Results, a List-Unsubscribe with its long links. */
export const MAX_FIELD_BYTES = 4 * 1024;
/** Fields that are lists of people or messages: thousands of recipients are real, and « Reply all » needs them. */
export const MAX_LIST_FIELD_BYTES = 256 * 1024;
/** All the fields that are not such lists together, and all the lists together. */
export const MAX_FIELDS_TOTAL = 256 * 1024;
export const MAX_LISTS_TOTAL = 1024 * 1024;
/** Lines of a block, folded ones included: 256 KB of recipients one a line is some 6 000. What follows is left out. */
export const MAX_LINES = 50_000;

const LIST_FIELDS = new Set(['to', 'cc', 'bcc', 'from', 'reply-to', 'references']);
const LF = 0x0a;
const CR = 0x0d;

/**
 * The same block with each field cut at its limit and the fields past the total left out; the same bytes when it is
 * short. A cut field stays in its place, so that the first Authentication-Results is still the first one. In one pass.
 */
export function boundHeaderBlock(raw: Uint8Array): Uint8Array {
  if (raw.length <= MAX_FIELD_BYTES) return raw;
  // Mail that ends its lines with CR alone (see `crOnlyAsCrlf`).
  const eol = raw.indexOf(LF) === -1 ? CR : LF;
  const kept: Uint8Array[] = [];
  let left = 0;
  let list = false;
  let fields = MAX_FIELDS_TOTAL;
  let lists = MAX_LISTS_TOTAL;
  let cut = false;
  let lines = 0;
  for (let at = 0; at < raw.length; ) {
    const found = raw.indexOf(eol, at);
    const next = found === -1 ? raw.length : found + 1;
    const first = raw[at];
    // An empty line ends the header block.
    if (first === eol || (first === CR && raw[at + 1] === LF)) {
      kept.push(raw.subarray(at));
      break;
    }
    if (++lines > MAX_LINES) {
      cut = true;
      break;
    }
    if (first !== 0x20 && first !== 0x09) {
      const name = Buffer.from(raw.subarray(at, Math.min(next, at + 16))).toString('latin1');
      list = LIST_FIELDS.has(name.slice(0, name.indexOf(':')).trim().toLowerCase());
      left = list ? Math.min(MAX_LIST_FIELD_BYTES, lists) : Math.min(MAX_FIELD_BYTES, fields);
    }
    const size = next - at;
    const take = Math.min(size, left);
    if (take > 0) {
      kept.push(raw.subarray(at, at + take));
      if (take < size) kept.push(eol === CR ? Uint8Array.of(CR) : Uint8Array.of(CR, LF));
    }
    if (take < size) cut = true;
    left -= take;
    if (list) lists -= take;
    else fields -= take;
    if (take < size) left = 0;
    at = next;
  }
  return cut ? Buffer.concat(kept) : raw;
}
