// The decisions of the out-of-office reply that Plimail sends itself (specs/api/autoreply.md#when-plimail-replies):
// which incoming message gets a reply, the period check in the user's time zone, and the reply's subject and
// threading headers. Pure functions over a raw header block, so every rule is tested on its own.

/** Why a message gets no reply. One code per rule, logged and tested. */
export type SkipReason =
  | 'no_sender'
  | 'own_address'
  | 'no_reply_sender'
  | 'auto_submitted'
  | 'precedence'
  | 'mailing_list'
  | 'suppressed'
  | 'null_return_path'
  | 'no_return_path'
  | 'not_direct_recipient'
  | 'spam'
  | 'report';

export type Decision =
  | { reply: true; sender: string; from: string; recipient: string }
  | { reply: false; reason: SkipReason };

/** Header fields of a raw header block, names in lower case, folded lines joined, in order. */
export type HeaderFields = Map<string, string[]>;

/** Parses the header block (bytes up to the first empty line) of a raw message. Never throws. */
export function parseHeaderBlock(raw: Uint8Array | string): HeaderFields {
  const text = typeof raw === 'string' ? raw : Buffer.from(raw).toString('latin1');
  const end = text.search(/\r?\n\r?\n/);
  const head = (end < 0 ? text : text.slice(0, end)).replace(/\r?\n[ \t]+/g, ' ');
  const fields: HeaderFields = new Map();
  for (const line of head.split(/\r?\n/)) {
    const colon = line.indexOf(':');
    if (colon <= 0) continue;
    const name = line.slice(0, colon).trim().toLowerCase();
    if (!/^[\x21-\x39\x3b-\x7e]+$/.test(name)) continue;
    const list = fields.get(name) ?? [];
    list.push(line.slice(colon + 1).trim());
    fields.set(name, list);
  }
  return fields;
}

const first = (h: HeaderFields, name: string) => h.get(name)?.[0];

/** The parts of an address list, split on commas outside quotes, angle brackets and comments. */
function splitList(value: string): string[] {
  const parts: string[] = [];
  let cur = '';
  let quoted = false;
  let angle = 0;
  let comment = 0;
  for (let i = 0; i < value.length; i++) {
    const ch = value[i] as string;
    if (quoted) {
      cur += ch;
      if (ch === '\\' && i + 1 < value.length) cur += value[++i];
      else if (ch === '"') quoted = false;
      continue;
    }
    if (ch === '"' && comment === 0) quoted = true;
    else if (ch === '(') comment++;
    else if (ch === ')' && comment > 0) comment--;
    else if (ch === '<' && comment === 0) angle++;
    else if (ch === '>' && angle > 0 && comment === 0) angle--;
    if ((ch === ',' || ch === ';') && !angle && !comment) {
      parts.push(cur);
      cur = '';
      continue;
    }
    cur += ch;
  }
  parts.push(cur);
  return parts.map((p) => p.trim()).filter(Boolean);
}

const ADDRESS_RE = /^[^\s@<>"(),;:]+@[^\s@<>"(),;:]+$/;

/**
 * The addresses of an address header (`To`, `Cc`, `From`), lower case: the part in angle brackets, else
 * the bare address without its comment. Group names (`team: a@x, b@y;`) are dropped. A display name that
 * looks like an address is never taken for one.
 */
export function addressesOf(value: string | undefined): string[] {
  if (!value) return [];
  const out: string[] = [];
  for (let part of splitList(value)) {
    // a group's display name: `name: first@x` (the colon outside quotes and brackets)
    const group = /^(?:"[^"]*"|[^"<:])*:/.exec(part);
    if (group && !part.slice(0, group[0].length).includes('<')) part = part.slice(group[0].length).trim();
    const angle = /<([^<>]*)>\s*(?:\([^)]*\)\s*)*$/.exec(part);
    const candidate = (angle ? (angle[1] ?? '') : part.replace(/\([^)]*\)/g, ''))
      .trim()
      .replace(/^mailto:/i, '');
    if (ADDRESS_RE.test(candidate)) out.push(candidate.toLowerCase());
  }
  return out;
}

/**
 * Local parts that never get a reply: robots, bounces and list software (RFC 3834 section 2, the senders
 * RFC 5230 section 4.6 names, and the common no-reply spellings).
 */
const NO_REPLY_LOCAL =
  /^(?:no[-_.]?reply|do[-_.]?not[-_.]?reply|mailer[-_.]?daemon|postmaster|bounces?|listserv|majordomo|owner-.+|.+-(?:request|bounces?|owner))(?:[+-].*)?$/i;

export function isNoReplySender(address: string): boolean {
  const at = address.lastIndexOf('@');
  const local = at < 0 ? address : address.slice(0, at);
  return NO_REPLY_LOCAL.test(local) || /^no[-_.]?reply/i.test(local);
}

const LIST_HEADERS = ['list-id', 'list-unsubscribe', 'list-post', 'list-owner', 'list-help', 'mailing-list'];

export type DecideContext = {
  /** The account's address and its aliases, any case. */
  ownAddresses: readonly string[];
};

/**
 * Whether Plimail answers this message, from its header block. The order only picks which reason is logged;
 * any one of them is enough to stay silent.
 */
export function decide(headers: HeaderFields, ctx: DecideContext): Decision {
  const own = new Set(ctx.ownAddresses.map((a) => a.trim().toLowerCase()));
  const from = addressesOf(first(headers, 'from'));
  if (from.length !== 1) return { reply: false, reason: 'no_sender' };
  const sender = from[0] as string;
  if (own.has(sender)) return { reply: false, reason: 'own_address' };
  if (isNoReplySender(sender)) return { reply: false, reason: 'no_reply_sender' };

  const auto = first(headers, 'auto-submitted');
  if (auto !== undefined && (auto.split(';')[0] ?? '').trim().toLowerCase() !== 'no')
    return { reply: false, reason: 'auto_submitted' };
  const precedence = (first(headers, 'precedence') ?? '').trim().toLowerCase();
  if (precedence === 'list' || precedence === 'bulk' || precedence === 'junk')
    return { reply: false, reason: 'precedence' };
  if (LIST_HEADERS.some((n) => headers.has(n))) return { reply: false, reason: 'mailing_list' };
  const suppress = (headers.get('x-auto-response-suppress') ?? []).join(',').toLowerCase();
  if (/\b(all|oof|autoreply)\b/.test(suppress)) return { reply: false, reason: 'suppressed' };

  // The reply goes to the envelope sender, never to a From that may be someone else's address (backscatter);
  // a message without Return-Path (copied in by a client, not delivered) gets none.
  const returnPath = headers.get('return-path');
  if (returnPath?.some((v) => /^<\s*>$/.test(v.trim()))) return { reply: false, reason: 'null_return_path' };
  const envelope = addressesOf(returnPath?.[0])[0];
  if (!envelope) return { reply: false, reason: 'no_return_path' };
  if (own.has(envelope)) return { reply: false, reason: 'own_address' };
  if (isNoReplySender(envelope)) return { reply: false, reason: 'no_reply_sender' };

  const type = (first(headers, 'content-type') ?? '').toLowerCase();
  if (/^multipart\/report\b/.test(type) || /^message\/(delivery-status|disposition-notification)/.test(type))
    return { reply: false, reason: 'report' };
  if (
    /^\s*yes\b/i.test(first(headers, 'x-spam-flag') ?? '') ||
    /^\s*yes\b/i.test(first(headers, 'x-spam-status') ?? '') ||
    /^\s*yes\b/i.test(first(headers, 'x-spam') ?? '')
  )
    return { reply: false, reason: 'spam' };

  const direct = [
    ...(headers.get('to') ?? []).flatMap(addressesOf),
    ...(headers.get('cc') ?? []).flatMap(addressesOf),
  ];
  if (!direct.some((a) => own.has(a))) return { reply: false, reason: 'not_direct_recipient' };
  const recipient = direct.find((a) => own.has(a)) as string;
  return { reply: true, sender: envelope, from: sender, recipient };
}

/** `YYYY-MM-DD` of `at` in `timeZone` (IANA); the UTC date when the zone is unknown. */
export function localDate(at: Date, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(at);
  } catch {
    return at.toISOString().slice(0, 10);
  }
}

export function isTimeZone(value: string): boolean {
  if (!value || value.length > 64) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

/** Whether `at` is within the period: both dates inclusive, whole days in `timeZone`; no date is open-ended. */
export function inPeriod(
  period: { startDate: string | null; endDate: string | null; timeZone: string },
  at: Date,
): boolean {
  const today = localDate(at, period.timeZone);
  if (period.startDate && today < period.startDate) return false;
  if (period.endDate && today > period.endDate) return false;
  return true;
}

/** Turns CR, LF and other control characters a header must not carry into spaces. */
const oneLine = (s: string) =>
  [...s]
    .map((ch) => {
      const cp = ch.codePointAt(0) as number;
      return cp < 0x20 || cp === 0x7f ? ' ' : ch;
    })
    .join('')
    .replace(/ {2,}/g, ' ')
    .trim();

/** The reply's subject: the custom one, or `Re: ` and the original (once, whatever the case of `re:`). */
export function replySubject(
  setting: { subjectMode: 'custom' | 'reply'; subject: string },
  original: string | undefined,
): string {
  const custom = oneLine(setting.subject);
  if (setting.subjectMode === 'custom' && custom) return custom;
  const orig = oneLine(original ?? '');
  if (!orig) return custom || 'Re:';
  return /^re\s*:/i.test(orig) ? orig : `Re: ${orig}`;
}

const MSG_ID = /<[^<>\s]+>/g;

/** `In-Reply-To` and `References` for a reply to a message with these headers (RFC 5322 section 3.6.4). */
export function threadingHeaders(headers: HeaderFields): Record<string, string> {
  const id = (first(headers, 'message-id') ?? '').match(MSG_ID)?.[0];
  if (!id) return {};
  const refs = (first(headers, 'references') ?? first(headers, 'in-reply-to') ?? '').match(MSG_ID) ?? [];
  // the newest references are the ones that matter; a long chain is cut from the front
  const chain = [...refs.filter((r) => r !== id).slice(-19), id];
  return { 'In-Reply-To': id, References: chain.join(' ') };
}

/** The raw subject header of the message, as the server holds it (not decoded: it is only reused). */
export function rawSubject(headers: HeaderFields): string | undefined {
  return first(headers, 'subject');
}
