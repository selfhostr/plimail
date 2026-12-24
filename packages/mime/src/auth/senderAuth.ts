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
  /** The header could not be read with certainty (an open quote or comment, a stray backslash): it counts for nothing. */
  unreadable: boolean;
  /** Every DMARC result of the header, with its `header.from` when it gave one: two that differ cancel each other. */
  dmarc: { result: string; from: string | null }[];
  dkim: { result: string; domain: string | null }[];
  spf: string | null;
  /** `smtp.mailfrom` of the first SPF result, lower case (null when it gave none, `?` when it gave it twice). */
  spfMailfrom: string | null;
  /** Every SMTP AUTH result (RFC 8601 section 2.7.4) with its `smtp.auth`, the identity the client authenticated as. */
  auth: { result: string; user: string | null }[];
  /** Every `method=result` pair, at most 16: only for the log (names of methods and results, nothing a sender wrote). */
  pairs: string[];
  /** The `by` host of every Received line above this header, top first; '' for a `by` that is no host name. */
  above: string[];
  /** The `by` host of the first Received line below this header ('' for no host name, null when none). */
  belowBy: string | null;
};

export type AuthStamp = {
  /** The `by` host of the topmost Received line that has one: the server that took the mail in. */
  receivedBy: string | null;
  /** The domain of the first From address. */
  fromDomain: string | null;
  /** The `by` host of the very first Received line ('' when it names no host, null when the block has none). */
  firstReceivedBy: string | null;
  /** How many Received lines the block has. */
  receivedCount: number;
  /**
   * The address a Postfix-style topmost Received line says the sender authenticated as (`(Authenticated sender: a@b)`,
   * smtpd_sasl_authenticated_header), read only from the strict shape `authSenderOf` accepts; null otherwise.
   */
  authSender: string | null;
  /** The first From address, lower case. */
  fromEmail: string;
  /** How many Authentication-Results lines the block has (`entries` keeps the first four). */
  arCount: number;
  entries: ArEntry[];
  /** Put in the mailbox by an import (`IMPORTED_HEADER`): no server received it, its headers are a file's. */
  imported?: boolean;
};

/** Written by the import on top of each message. A sender who writes it only makes his own mail unverified. */
export const IMPORTED_HEADER = 'X-Plimail-Imported';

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

const HOST = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;

function hostOf(value: string): string {
  const host = value.trim().toLowerCase().replace(/\.$/, '');
  return HOST.test(host) && /[a-z]/.test(host.slice(host.lastIndexOf('.') + 1)) ? host : '';
}

/** `value` with a space for each `( ... )`. One pass: a sender may write thousands of `(` that nothing closes. */
function withoutComments(value: string): string {
  let out = '';
  let from = 0;
  for (;;) {
    const open = value.indexOf('(', from);
    const close = open < 0 ? -1 : value.indexOf(')', open + 1);
    if (close < 0) return out + value.slice(from);
    out += `${value.slice(from, open)} `;
    from = close + 1;
  }
}

/** `by <host>` of a Received header ('' when it names none, like Google's `by 2002:a17:...`). */
function receivedByOf(value: string): string {
  const m = /\bby\s+([^\s;()]+)/i.exec(withoutComments(value));
  return m?.[1] ? hostOf(m[1]) : '';
}

/** What a quoted string may keep: the sender chooses text that the server copies, quoted, into its header. */
const SAFE_QUOTED = /^[A-Za-z0-9.@_+-]*$/;
/** Stands where a comment was: not white space, so that text around a comment can never become a separate word. */
const COMMENT = '\u0001';

/**
 * Splits the value of an Authentication-Results header on the semicolons that are neither in a quoted string nor in
 * a comment (RFC 5322 comments nest, `\` quotes in both). A quoted string with anything but plain characters in it
 * is emptied (`""`): what a sender typed in his MAIL FROM or in a DKIM identity can never be read as a result. Null
 * when the text cannot be read with certainty: an open quote or comment, a `)` with no `(`, a backslash outside.
 */
export function lexAuthResults(value: string): string[] | null {
  const segments: string[] = [];
  let current = '';
  let depth = 0;
  for (let i = 0; i < value.length; i++) {
    const c = value[i] as string;
    if (depth > 0) {
      if (c === '\\') i++;
      else if (c === '(') depth++;
      else if (c === ')' && --depth === 0) current += COMMENT;
    } else if (c === '(') depth = 1;
    else if (c === ')' || c === '\\') return null;
    else if (c === '"') {
      let body = '';
      let closed = false;
      for (i++; i < value.length; i++) {
        const d = value[i] as string;
        if (d === '\\') body += value[++i] ?? '';
        else if (d === '"') {
          closed = true;
          break;
        } else body += d;
      }
      if (!closed) return null;
      current += SAFE_QUOTED.test(body) ? `"${body}"` : '""';
    } else if (c === ';') {
      segments.push(current);
      current = '';
    } else current += c;
  }
  if (depth > 0) return null;
  segments.push(current);
  return segments;
}

const unquote = (v: string) => v.replace(/"/g, '').toLowerCase();
/** A property value: a run of plain characters and quoted strings. */
const VALUE = '((?:"[^"]*"|[^\\s"])+)';

/** The one value of `ptype.name=` in a result: null when it is not there, `?` (never a domain) when it is there twice. */
function prop(part: string, ptype: string, name: string): string | null {
  const all = [...part.matchAll(new RegExp(`(?:^|\\s)${ptype}\\.${name}\\s*=\\s*${VALUE}`, 'gi'))];
  if (all.length > 1) return '?';
  return all[0]?.[1] ? unquote(all[0][1]) : null;
}

function entryOf(value: string, above: string[]): ArEntry {
  const parts = lexAuthResults(value);
  const entry: ArEntry = {
    id: null,
    unreadable: parts === null,
    dmarc: [],
    dkim: [],
    spf: null,
    spfMailfrom: null,
    auth: [],
    pairs: [],
    above,
    belowBy: null,
  };
  if (!parts) {
    // Still named, so that it counts as the server's own and the verdict says "unreadable" rather than "other server".
    entry.id = /^\s*([a-z0-9][a-z0-9.-]*)\s*(?:;|\s\d+\s*;)/i.exec(value)?.[1]?.toLowerCase() ?? null;
    return entry;
  }
  const first = (parts[0] ?? '').replaceAll(COMMENT, ' ').trim();
  // "mx.example.net 1" or "mx.example.net": the authserv-id and an optional version. A first part with "=" is a result.
  entry.id = first === '' || first.includes('=') ? null : (first.split(/\s+/)[0]?.toLowerCase() ?? null);
  for (const part of entry.id === null ? parts : parts.slice(1)) {
    const head = new RegExp(`^\\s*([a-z0-9-]+)(?:/\\d+)?\\s*=\\s*([a-z]+)(?=\\s|$|${COMMENT})`, 'i').exec(
      part,
    );
    if (!head?.[1] || !head[2]) continue;
    const method = head[1].toLowerCase();
    const result = head[2].toLowerCase();
    if (entry.pairs.length < 16) entry.pairs.push(`${method}=${result}`);
    if (method === 'dmarc') {
      if (entry.dmarc.length < 4) entry.dmarc.push({ result, from: prop(part, 'header', 'from') });
    } else if (method === 'dkim') {
      const identity = prop(part, 'header', 'i');
      const domain =
        prop(part, 'header', 'd') ?? (identity ? identity.slice(identity.lastIndexOf('@') + 1) : null);
      if (entry.dkim.length < 8) entry.dkim.push({ result, domain: domain || null });
    } else if (method === 'spf' && entry.spf === null) {
      entry.spf = result;
      entry.spfMailfrom = prop(part, 'smtp', 'mailfrom');
    } else if (method === 'auth') {
      if (entry.auth.length < 4) entry.auth.push({ result, user: prop(part, 'smtp', 'auth') });
    }
  }
  return entry;
}

/**
 * The address of `(Authenticated sender: a@b)` in a Postfix Received line, or null. The line is read word by word and
 * comment by comment (comments nest), and only this shape counts: `from <helo> (<client>) [more comments] (Authenticated
 * sender: <address>) by <host> ... with ESMTPSA|ESMTPA`, the mention being the last comment before `by`, the whole of its
 * comment and the only one of its kind at that level. What the client chose (the HELO name, the reverse name) can
 * neither close its own comment and open another (the comment must then end exactly after the address, while Postfix
 * adds ` [ip]` to the client's), nor hold the mention inside another comment (a nested one is not at this level).
 * Documented: smtpd_sasl_authenticated_header, http://www.postfix.org/postconf.5.html#smtpd_sasl_authenticated_header
 */
export function authSenderOf(value: string, by: string): string | null {
  if (by === '') return null;
  const words: string[] = [];
  const comments: string[] = [];
  let word = '';
  let depth = 0;
  let body = '';
  const flush = () => {
    if (word !== '') words.push(word);
    word = '';
  };
  for (const c of value) {
    if (depth > 0) {
      if (c === '(') {
        depth++;
        body += c;
      } else if (c === ')') {
        depth--;
        if (depth === 0) {
          comments.push(body);
          words.push('\u0001');
          body = '';
        } else body += c;
      } else body += c;
    } else if (c === '(') {
      flush();
      depth = 1;
    } else if (c === ')') return null;
    else if (/\s/.test(c)) flush();
    else word += c;
  }
  flush();
  if (depth > 0) return null;
  // from <helo> ( ... )+ by <host> ...
  if (words[0]?.toLowerCase() !== 'from' || !words[1] || words[1] === '\u0001') return null;
  const byAt = words.findIndex((w) => w.toLowerCase() === 'by');
  if (byAt < 3 || words[byAt + 1]?.toLowerCase().replace(/\.$/, '') !== by) return null;
  const between = words.slice(2, byAt);
  if (between.length < 2 || between.some((w) => w !== '\u0001')) return null;
  const mine = comments.slice(0, between.length);
  const matches = mine.filter((c) => /^Authenticated sender:/i.test(c));
  const last = mine[mine.length - 1] ?? '';
  const m = /^Authenticated sender: ([^\s()<>[\];,"]+@[^\s()<>[\];,"]+)$/i.exec(last);
  if (!m?.[1] || matches.length !== 1) return null;
  const withAt = words.findIndex((w) => w.toLowerCase() === 'with');
  if (withAt < byAt || !/^ESMTPS?A$/i.test(words[withAt + 1] ?? '')) return null;
  return m[1].toLowerCase();
}

/** The summary of a raw header block. `fromEmail` is the address of the From header. */
export function stampOf(block: Uint8Array | string, fromEmail: string): AuthStamp {
  const lines = orderedHeaders(block);
  const imported = lines.some((l) => l.name === IMPORTED_HEADER.toLowerCase());
  const hosts: string[] = [];
  const entries: ArEntry[] = [];
  let arCount = 0;
  let receivedBy: string | null = null;
  let authSender: string | null = null;
  const open: ArEntry[] = [];
  for (const { name, value } of lines) {
    if (name === 'received') {
      const host = receivedByOf(value);
      if (hosts.length === 0) authSender = authSenderOf(value, host);
      hosts.push(host);
      for (const e of open.splice(0)) e.belowBy = host;
      if (receivedBy === null && host !== '') receivedBy = host;
    } else if (name === 'authentication-results') {
      arCount++;
      if (entries.length < MAX_ENTRIES) {
        const e = entryOf(value, [...hosts]);
        entries.push(e);
        open.push(e);
      }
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
  return {
    ...(imported ? { imported } : {}),
    // Not a vote for the name of the account's server either.
    receivedBy: imported ? null : receivedBy,
    firstReceivedBy: hosts[0] ?? null,
    receivedCount: hosts.length,
    authSender,
    fromEmail: fromEmail.trim().toLowerCase(),
    fromDomain,
    arCount,
    entries,
  };
}

export type SenderReason =
  | 'ok'
  | 'sealed'
  | 'junk'
  | 'unknown_server'
  | 'no_header'
  | 'other_server'
  | 'no_pass'
  | 'not_aligned'
  | 'unreadable'
  | 'not_top'
  | 'no_receipt'
  | 'authenticated'
  | 'imported';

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

/**
 * Names of one provider that sit under two registrable domains, each pair listed with its public source. Nothing is
 * guessed: a pair is added only when a public page ties both domains to one operator.
 * - infomaniak.ch and infomaniak.com: Infomaniak's own documentation (https://www.infomaniak.com/en/support/faq/2110/manage-mx-records,
 *   published on infomaniak.com) names `mta-gw.infomaniak.ch` as the mail host of its customers' domains. Seen in
 *   production on 2026-12-23: mail received "by mda-3-0422.mail.infomaniak.ch" stamped "mx.infomaniak.com".
 */
const SAME_OPERATOR: readonly (readonly string[])[] = [['infomaniak.ch', 'infomaniak.com']];

const operatorOf = (host: string): string => {
  const domain = registrableDomain(host);
  if (domain === null) return '';
  return SAME_OPERATOR.find((group) => group.includes(domain))?.[0] ?? domain;
};

/** Two names of one server: the same host, or hosts of one registrable domain (or of one listed operator). */
export function sameServer(a: string, b: string): boolean {
  const x = a.toLowerCase().replace(/\.$/, '');
  const y = b.toLowerCase().replace(/\.$/, '');
  if (x === y) return true;
  const ox = operatorOf(x);
  return ox !== '' && ox === operatorOf(y);
}

/**
 * Providers whose server must remove an Authentication-Results header that came with the mail and carries its own
 * name (RFC 8601 section 5, https://www.rfc-editor.org/rfc/rfc8601#section-5), and which write theirs below their own
 * Received lines, so that the position cannot tell theirs from a forged one. Microsoft documents that it stamps the
 * header on inbound mail (https://learn.microsoft.com/en-us/defender-office-365/message-headers-eop-mdo). Neither
 * provider says publicly that it removes a forged one: that is the RFC's duty for them, not something measured here.
 */
const STRIPPING_PROVIDERS = new Set(['google.com', ...STAMP_WITHOUT_ID]);

/**
 * Operators whose server writes its headers directly below its own Received line (the second place), measured on
 * production mail on 2026-12-23 (names and positions only): Infomaniak mail never has one at the top; two headers
 * named "mx.infomaniak.com" sit under the Received line "by mda-*.mail.infomaniak.ch", and a third lower. Listed by the
 * name `operatorOf` gives (the first domain of its group).
 */
const SECOND_PLACE_OPERATORS = new Set(['infomaniak.ch']);

/**
 * Whether the server `trusted` vouches for the sender of a mail. `trusted` is the name learnt for the account from
 * its top Received lines (null while none is known); `hosts` are the other names that server was seen to call itself
 * (a server that names itself by the recipient's domain). A header is believed in three cases only, and in none is a
 * name enough on its own (the name is in every Received line a sender has ever seen, so he can write a header with it):
 * - A provider that removes the headers of its own name (`STRIPPING_PROVIDERS`): exactly one header names it, and
 *   every Received line above it is the provider's.
 * - An operator that writes in the second place (`SECOND_PLACE_OPERATORS`): the highest group of headers, which must
 *   be directly under one Received line of the operator and above another of the operator's, all named like it. A
 *   header lower than that group is not read at all.
 * - Anywhere else, a header with no Received line above it, whatever it is called: the receiving server writes its
 *   Received line above everything a sender sent, so the sender cannot write higher. The first Received line below
 *   those headers must name the server (or an alias, or a name it was seen to use): a server that adds no Received line
 *   leaves the sender's own header at the top. A header lower than that counts for nothing. The headers at the top are
 *   read together (one milter writes DKIM, another DMARC).
 * - Verified: `dmarc=pass` (every DMARC result, and none to the contrary), or `dkim=pass` for a domain of the From
 *   domain's organisation (`aligned`). A header that cannot be read with certainty counts for nothing.
 * Without any header: a mail with one Received line only, written by the server, that says the sender authenticated
 * as exactly the address in From (`authSenderOf`) is verified; the mention alone, or ESMTPSA alone, is not enough.
 */
export function judgeSender(
  stamp: AuthStamp,
  ctx: { trusted: string | null; junk: boolean; hosts?: readonly string[] },
): SenderVerdict {
  const verdict = judgeHeaders(stamp, ctx);
  // Junk is never verified; a failure the server reported there is one all the same.
  return ctx.junk ? { verified: false, reason: 'junk', failed: verdict.failed } : verdict;
}

function judgeHeaders(
  stamp: AuthStamp,
  ctx: { trusted: string | null; hosts?: readonly string[] },
): SenderVerdict {
  const no = (reason: SenderReason, failed = false): SenderVerdict => ({ verified: false, reason, failed });
  if (stamp.imported) return no('imported');
  if (!ctx.trusted) return { verified: null, reason: 'unknown_server', failed: false };
  const trusted = ctx.trusted;
  const names = [trusted, ...(ctx.hosts ?? [])];
  const isOurs = (host: string | null) => !!host && names.some((n) => sameServer(host, n));
  if (stamp.arCount === 0) {
    if (
      stamp.receivedCount === 1 &&
      stamp.authSender !== null &&
      stamp.authSender === stamp.fromEmail &&
      isOurs(stamp.firstReceivedBy)
    )
      return { verified: true, reason: 'authenticated', failed: false };
    return no('no_header');
  }
  let seen: Pick<ArEntry, 'dmarc' | 'dkim' | 'auth'>;
  const operator = operatorOf(trusted);
  if (STRIPPING_PROVIDERS.has(registrableDomain(trusted) ?? '')) {
    const withoutId = STAMP_WITHOUT_ID.has(registrableDomain(trusted) ?? '');
    const ours = stamp.entries.filter((e) => (e.id === null ? withoutId : sameServer(e.id, trusted)));
    const [entry] = ours;
    if (ours.length !== 1 || !entry || stamp.arCount > stamp.entries.length) return no('other_server');
    if (entry.unreadable) return no('unreadable');
    if (entry.above.some((host) => host !== '' && !sameServer(host, trusted))) return no('other_server');
    seen = entry;
  } else if (SECOND_PLACE_OPERATORS.has(operator)) {
    const place = Math.min(...stamp.entries.map((e) => e.above.length));
    const group = stamp.entries.filter((e) => e.above.length === place);
    if (place !== 1) return no('not_top');
    // More headers than the list holds, and all of them in the group: the end of the group is not seen.
    if (group.length === stamp.entries.length && stamp.arCount > stamp.entries.length)
      return no('other_server');
    if (group.some((e) => e.unreadable)) return no('unreadable');
    // Every header of the group is the operator's, under one Received of the operator and above another of its own.
    if (group.some((e) => e.id === null || !sameServer(e.id, trusted))) return no('other_server');
    if (group.some((e) => e.above.some((h) => h === '' || !sameServer(h, trusted))))
      return no('other_server');
    if (group.some((e) => !e.belowBy || !sameServer(e.belowBy, trusted))) return no('no_receipt');
    seen = {
      dmarc: group.flatMap((e) => e.dmarc),
      dkim: group.flatMap((e) => e.dkim),
      auth: group.flatMap((e) => e.auth),
    };
  } else {
    const top = stamp.entries.filter((e) => e.above.length === 0);
    if (top.length === 0) return no('not_top');
    if (!isOurs(stamp.firstReceivedBy)) return no('no_receipt');
    if (top.some((e) => e.unreadable)) return no('unreadable');
    seen = {
      dmarc: top.flatMap((e) => e.dmarc),
      dkim: top.flatMap((e) => e.dkim),
      auth: top.flatMap((e) => e.auth),
    };
  }
  const failed =
    seen.dmarc.some((d) => FAILURES.has(d.result)) || seen.dkim.some((d) => FAILURES.has(d.result));
  const from = stamp.fromDomain ? stamp.fromDomain.toLowerCase() : null;
  if (!from || !registrableDomain(from)) return no('not_aligned', failed);
  if (new Set(seen.dmarc.map((d) => d.result)).size > 1) return no('unreadable', failed);
  // A DMARC failure of the server is the last word: an aligned DKIM pass beside it cannot turn it into a yes.
  if (seen.dmarc.some((d) => FAILURES.has(d.result))) return no('not_aligned', true);
  if (seen.dmarc.length > 0 && seen.dmarc.every((d) => d.result === 'pass')) {
    if (seen.dmarc.every((d) => d.from === null || aligned(d.from, from)))
      return { verified: true, reason: 'ok', failed: false };
    return no('not_aligned', failed);
  }
  const passes = seen.dkim.filter((d) => d.result === 'pass');
  if (passes.some((d) => d.domain !== null && aligned(d.domain, from)))
    return { verified: true, reason: 'ok', failed: false };
  if (!failed && authenticatedAs(seen.auth, stamp.fromEmail))
    return { verified: true, reason: 'authenticated', failed: false };
  return no(passes.length > 0 ? 'not_aligned' : 'no_pass', failed);
}

/**
 * The client authenticated as exactly the address of From: one SMTP AUTH result in the server's own headers, `pass`,
 * whose `smtp.auth` (the identity the AUTH command gave, RFC 8601 section 2.7.4) is that address. Two AUTH results, a
 * result that is not a pass, an identity written twice or in no form of an address all count for nothing. A mail that
 * did not come through authentication carries no such pass; one that did carries the sender's own login, which is
 * the From address only for himself.
 */
export function authenticatedAs(
  auth: readonly { result: string; user: string | null }[],
  fromEmail: string,
): boolean {
  const [one, ...more] = auth;
  return (
    more.length === 0 &&
    one?.result === 'pass' &&
    one.user?.includes('@') === true &&
    fromEmail !== '' &&
    one.user === fromEmail.trim().toLowerCase()
  );
}

/**
 * Both names belong to one organisation (relaxed alignment, RFC 7489), and one is the other or above it. Two names
 * side by side (`a.uk.com`, `b.uk.com`) are not enough: under a suffix that a company sells names of, and which the
 * ICANN part of the list does not have, they are two strangers.
 */
export function aligned(a: string, b: string): boolean {
  const x = a.replace(/\.$/, '').toLowerCase();
  const y = b.replace(/\.$/, '').toLowerCase();
  if (x !== y && !x.endsWith(`.${y}`) && !y.endsWith(`.${x}`)) return false;
  const domain = registrableDomain(x);
  return domain !== null && domain === registrableDomain(y);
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
