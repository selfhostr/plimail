// Who sent a mail, as far as the server that received it can tell (specs/api/mail-sender-verified.md).
//
// An address in From is typed by the sender. What can be believed is what the RECEIVING server wrote: an
// Authentication-Results header (RFC 8601) naming itself in its authserv-id, which it must first remove from the
// message when the sender brought one of its own (RFC 8601 section 5). This file reads the header block top-down
// into a small summary (`stampOf`), then judges the summary against the name of the account's server
// (`judgeSender`). Nothing here reads a body, and a pass written by anybody else counts for nothing.
import { createHash } from 'node:crypto';
import { registrableDomain } from './registrableDomain.ts';

/** One Authentication-Results header, reduced to what a verdict needs. */
export type ArEntry = {
  /** The authserv-id: the first word. Null when the header starts with a result (Microsoft 365 writes it so). */
  id: string | null;
  dmarc: string | null;
  /** `header.from` of the DMARC result, when it gave one. */
  dmarcFrom: string | null;
  dkim: { result: string; domain: string | null }[];
  spf: string | null;
  /** The `by` host of every Received line above this header, top first; '' for a `by` that is no host name. */
  above: string[];
};

export type AuthStamp = {
  /** The `by` host of the topmost Received line that has one: the server that took the mail in. */
  receivedBy: string | null;
  /** The domain of the first From address. */
  fromDomain: string | null;
  /** How many Authentication-Results lines the block has (`entries` keeps the first four). */
  arCount: number;
  entries: ArEntry[];
};

const MAX_ENTRIES = 4;
const MAX_HEADER_LINES = 400;

type Line = { name: string; value: string };

/** The header lines of a block in the order they are written, folded lines joined. */
export function orderedHeaders(block: Uint8Array | string): Line[] {
  const text = typeof block === 'string' ? block : Buffer.from(block).toString('latin1');
  const out: Line[] = [];
  let current: Line | null = null;
  for (const raw of text.split(/\r?\n/)) {
    if (raw === '') break;
    if (/^[ \t]/.test(raw)) {
      if (current) current.value += ` ${raw.trim()}`;
      continue;
    }
    const colon = raw.indexOf(':');
    if (colon <= 0) {
      current = null;
      continue;
    }
    current = { name: raw.slice(0, colon).trim().toLowerCase(), value: raw.slice(colon + 1).trim() };
    out.push(current);
    if (out.length >= MAX_HEADER_LINES) break;
  }
  return out;
}

/** The text without its RFC 5322 comments (nested ones too). */
function withoutComments(value: string): string {
  let depth = 0;
  let out = '';
  let quoted = false;
  for (let i = 0; i < value.length; i++) {
    const c = value[i] as string;
    if (c === '"' && depth === 0) quoted = !quoted;
    if (!quoted && c === '\\' && depth > 0) {
      i++;
      continue;
    }
    if (!quoted && c === '(') depth++;
    else if (!quoted && c === ')' && depth > 0) depth--;
    else if (depth === 0) out += c;
  }
  return out;
}

const HOST = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;

function hostOf(value: string): string {
  const host = value.trim().toLowerCase().replace(/\.$/, '');
  return HOST.test(host) && /[a-z]/.test(host.slice(host.lastIndexOf('.') + 1)) ? host : '';
}

/** `by <host>` of a Received header ('' when it names none, like Google's `by 2002:a17:...`). */
function receivedByOf(value: string): string {
  const m = /\bby\s+([^\s;()]+)/i.exec(withoutComments(value));
  return m?.[1] ? hostOf(m[1]) : '';
}

const unquote = (v: string) => v.replace(/^"|"$/g, '').toLowerCase();

function entryOf(value: string, above: string[]): ArEntry {
  const parts = withoutComments(value)
    .split(';')
    .map((p) => p.trim());
  const first = parts[0] ?? '';
  // "mx.example.net 1" or "mx.example.net": the authserv-id and an optional version. A first part with "=" is a result.
  const id = first === '' || first.includes('=') ? null : (first.split(/\s+/)[0]?.toLowerCase() ?? null);
  const entry: ArEntry = { id, dmarc: null, dmarcFrom: null, dkim: [], spf: null, above };
  for (const part of id === null ? parts : parts.slice(1)) {
    const head = /^([a-z0-9-]+)(?:\/\d+)?\s*=\s*([a-z]+)/i.exec(part);
    if (!head?.[1] || !head[2]) continue;
    const method = head[1].toLowerCase();
    const result = head[2].toLowerCase();
    const prop = (ptype: string, name: string) => {
      const m = new RegExp(`(?:^|\\s)${ptype}\\.${name}\\s*=\\s*("[^"]*"|\\S+)`, 'i').exec(part);
      return m?.[1] ? unquote(m[1]) : null;
    };
    if (method === 'dmarc' && entry.dmarc === null) {
      entry.dmarc = result;
      entry.dmarcFrom = prop('header', 'from');
    } else if (method === 'dkim') {
      const domain = prop('header', 'd') ?? prop('header', 'i')?.replace(/^.*@/, '') ?? null;
      if (entry.dkim.length < 8) entry.dkim.push({ result, domain });
    } else if (method === 'spf' && entry.spf === null) entry.spf = result;
  }
  return entry;
}

/** The summary of a raw header block. `fromEmail` is the address of the From header. */
export function stampOf(block: Uint8Array | string, fromEmail: string): AuthStamp {
  const lines = orderedHeaders(block);
  const hosts: string[] = [];
  const entries: ArEntry[] = [];
  let arCount = 0;
  let receivedBy: string | null = null;
  for (const { name, value } of lines) {
    if (name === 'received') {
      const host = receivedByOf(value);
      hosts.push(host);
      if (receivedBy === null && host !== '') receivedBy = host;
    } else if (name === 'authentication-results') {
      arCount++;
      if (entries.length < MAX_ENTRIES) entries.push(entryOf(value, [...hosts]));
    }
  }
  const at = fromEmail.lastIndexOf('@');
  const fromDomain =
    at > 0
      ? fromEmail
          .slice(at + 1)
          .trim()
          .toLowerCase() || null
      : null;
  return { receivedBy, fromDomain, arCount, entries };
}

export type SenderReason =
  | 'ok'
  | 'sealed'
  | 'junk'
  | 'unknown_server'
  | 'no_header'
  | 'other_server'
  | 'no_pass'
  | 'not_aligned';

export type SenderVerdict = {
  /** True: the server vouches for the From domain. False: it does not. Null: nothing can be said yet. */
  verified: boolean | null;
  reason: SenderReason;
  /** The server's own header reports a failure: nothing else (a seal) may turn this into a yes. */
  failed: boolean;
};

const FAILURES = new Set(['fail', 'softfail', 'hardfail', 'permerror', 'policy']);

/** Providers whose header carries no authserv-id, and which remove a header of that kind that came with the mail. */
const STAMP_WITHOUT_ID = new Set(['outlook.com', 'office365.com', 'office.com', 'exchangelabs.com']);

/** Two names of one server: the same host, or hosts of one registrable domain. */
export function sameServer(a: string, b: string): boolean {
  const x = a.toLowerCase().replace(/\.$/, '');
  const y = b.toLowerCase().replace(/\.$/, '');
  if (x === y) return true;
  const rx = registrableDomain(x);
  return rx !== null && rx === registrableDomain(y);
}

/**
 * Whether the server `trusted` vouches for the sender of a mail. `trusted` is the name learnt for the account from
 * its top Received line (null while none is known). The rules:
 * - Only a header that names the trusted server counts (or, for Microsoft's, none at all on a Microsoft server), and only
 *   one of them: two mean one came with the mail.
 * - Everything above it in the block was written by that server: a Received line of another host above it means the
 *   header was already there when the server took the mail in.
 * - Verified: `dmarc=pass`, or `dkim=pass` for a domain of the From domain's organisation.
 */
export function judgeSender(stamp: AuthStamp, ctx: { trusted: string | null; junk: boolean }): SenderVerdict {
  const no = (reason: SenderReason, failed = false): SenderVerdict => ({ verified: false, reason, failed });
  if (ctx.junk) return no('junk');
  if (!ctx.trusted) return { verified: null, reason: 'unknown_server', failed: false };
  if (stamp.arCount === 0) return no('no_header');
  const trusted = ctx.trusted;
  const withoutId = STAMP_WITHOUT_ID.has(registrableDomain(trusted) ?? '');
  const ours = stamp.entries.filter((e) => (e.id === null ? withoutId : sameServer(e.id, trusted)));
  const [entry] = ours;
  if (ours.length !== 1 || !entry || stamp.arCount > stamp.entries.length) return no('other_server');
  if (entry.above.some((host) => host !== '' && !sameServer(host, trusted))) return no('other_server');
  const failed =
    (entry.dmarc !== null && FAILURES.has(entry.dmarc)) || entry.dkim.some((d) => FAILURES.has(d.result));
  const from = stamp.fromDomain ? registrableDomain(stamp.fromDomain) : null;
  if (!from) return no('not_aligned', failed);
  const aligned = (domain: string | null) => domain !== null && registrableDomain(domain) === from;
  if (entry.dmarc === 'pass') {
    if (entry.dmarcFrom !== null && !aligned(entry.dmarcFrom)) return no('not_aligned', failed);
    return { verified: true, reason: 'ok', failed: false };
  }
  const passes = entry.dkim.filter((d) => d.result === 'pass');
  if (passes.some((d) => aligned(d.domain))) return { verified: true, reason: 'ok', failed: false };
  return no(passes.length > 0 ? 'not_aligned' : 'no_pass', failed);
}

const sha256 = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex');

const bare = (id: string) => id.trim().replace(/^<|>$/g, '');

/** The fingerprint a sent mail and the same mail received both give: what a gateway rarely rewrites. */
export function sealDigest(m: {
  messageId: string;
  from: string;
  to: readonly string[];
  cc: readonly string[];
  date: Date | string | null;
  subject: string;
}): string {
  const list = (a: readonly string[]) =>
    [...new Set(a.map((x) => x.trim().toLowerCase()).filter(Boolean))].sort().join(',');
  const when = m.date === null ? Number.NaN : new Date(m.date).getTime();
  return sha256(
    [
      `mid:${bare(m.messageId)}`,
      `from:${m.from.trim().toLowerCase()}`,
      `to:${list(m.to)}`,
      `cc:${list(m.cc)}`,
      `date:${Number.isNaN(when) ? '' : Math.floor(when / 1000)}`,
      `subject:${m.subject.trim().replace(/\s+/g, ' ')}`,
    ].join('\n'),
  );
}

/** The hash an address is kept under in a seal. */
export function addressHash(address: string): string {
  return sha256(address.trim().toLowerCase());
}

export const sealMessageId = bare;

/** What a row keeps of a header block until the store judges it: the stamp of the server and the seal fingerprint. */
export type SenderEvidence = { stamp: AuthStamp; seal: string | null };

/** `h` is the parsed header block (`parseHeadersOnly`). Nothing in it is trusted yet: the judge decides. */
export function evidenceOf(
  block: Uint8Array | string,
  h: {
    messageId: string | null;
    subject: string;
    from: readonly { email: string }[];
    to: readonly { email: string }[];
    cc: readonly { email: string }[];
    date: string | null;
  },
): SenderEvidence | null {
  const from = h.from[0]?.email;
  if (!from) return null;
  const seal = h.messageId
    ? sealDigest({
        messageId: h.messageId,
        from,
        to: h.to.map((a) => a.email),
        cc: h.cc.map((a) => a.email),
        date: h.date,
        subject: h.subject,
      })
    : null;
  return { stamp: stampOf(block, from), seal };
}
