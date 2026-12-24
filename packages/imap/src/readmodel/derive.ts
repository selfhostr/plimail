// Per-message columns the old sync derived from the header block and the envelope, beyond the
// ones `sync/exec/rows.ts` reads: the distinct Sender, and the addresses the message was
// delivered to.

/** Headers an MTA uses to record the address a message reached (BCC, catch-all, alias). */
const DELIVERY_HEADERS = new Set(['delivered-to', 'x-delivered-to', 'x-original-to', 'envelope-to']);
/** Sender-controlled and stored per message, so capped. */
export const MAX_DELIVERY_ADDRESSES = 50;

/** Unfolded header lines of the top-level block. Header names are ASCII; values are kept as latin1. */
function headerLines(headerBytes: Uint8Array): string[] {
  const block = Buffer.from(headerBytes).toString('latin1');
  const end = block.search(/\r?\n\r?\n/);
  const lines: string[] = [];
  for (const line of (end >= 0 ? block.slice(0, end) : block).split(/\r?\n/)) {
    if (/^[ \t]/.test(line) && lines.length > 0) lines[lines.length - 1] += ` ${line.trim()}`;
    else lines.push(line);
  }
  return lines;
}

/** Longer than any address (RFC 5321: 64 + 1 + 255), so a longer value is none. */
const MAX_ADDRESS_LENGTH = 320;

/**
 * The address of one entry: what the last `<...>` holds, or the bare text. No regular expression: a stranger writes
 * this header, it is read on the server's only thread at the sync, and one that retries from every "<" froze it.
 */
function addressOf(part: string): string {
  const open = part.endsWith('>') ? part.lastIndexOf('<') : -1;
  const email = (open >= 0 ? part.slice(open + 1, -1) : part).trim();
  return email.length <= MAX_ADDRESS_LENGTH && email.includes('@') ? email.toLowerCase() : '';
}

/** Addresses of one header value: `<a@b>` entries, or bare tokens with an "@", lowercased. */
function addressesIn(value: string): string[] {
  const out: string[] = [];
  let current = '';
  let quoted = false;
  const flush = () => {
    const address = addressOf(current.trim());
    current = '';
    if (address) out.push(address);
  };
  for (const c of value) {
    if (c === '"') quoted = !quoted;
    if (c === ',' && !quoted) flush();
    else current += c;
  }
  flush();
  return out;
}

/** Delivered-To, X-Delivered-To, X-Original-To and Envelope-To addresses, in header order. */
export function deliveryAddresses(headerBytes: Uint8Array | undefined): string[] {
  if (!headerBytes) return [];
  const found = new Set<string>();
  for (const line of headerLines(headerBytes)) {
    const colon = line.indexOf(':');
    if (colon < 1) continue;
    if (!DELIVERY_HEADERS.has(line.slice(0, colon).trim().toLowerCase())) continue;
    for (const a of addressesIn(line.slice(colon + 1))) {
      found.add(a);
      if (found.size >= MAX_DELIVERY_ADDRESSES) return [...found];
    }
  }
  return [...found];
}

type EnvelopeAddr = { name?: string; address?: string };

/**
 * The envelope Sender when it differs from From ("on behalf of", mailing lists, send-as).
 * Servers fill the envelope sender with From when the header is absent, so an equal one is no
 * information and gives null.
 */
export function distinctSender(
  envelopeSender: readonly EnvelopeAddr[] | undefined,
  fromEmail: string,
): { name: string; email: string } | null {
  const s = envelopeSender?.[0];
  const email = s?.address ?? '';
  if (!email || email.toLowerCase() === fromEmail.toLowerCase()) return null;
  return { name: s?.name ?? '', email };
}
