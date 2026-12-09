// What the junk filter looks at in a message. Only what the sync writes to the row: the body is not fetched
// when new mail arrives, so a token learned from a body could never be seen again when classifying. The same
// function runs when a mark trains the model and when new mail is classified, on the same columns.

/** The parts of a message row the filter reads. Addresses are plain, lower or mixed case. */
export type SpamMessage = {
  fromEmail: string;
  fromName: string;
  subject: string;
  /** Reply-To addresses. */
  replyTo: readonly string[];
  /** To and Cc addresses. */
  recipients: readonly string[];
  /** The account's own address: mail that does not name it was sent to someone else (Bcc, a list). */
  accountAddress: string;
  hasAttachments: boolean;
  /** A List-Unsubscribe header is present. */
  listUnsubscribe: boolean;
  messageId: string | null;
};

/** At most this many tokens per message: a subject of thousands of words must not bloat the model. */
export const MAX_TOKENS = 120;
const MIN_WORD = 2;
const MAX_WORD = 30;
const WORD = /[\p{L}\p{N}]+/gu;
// Scripts written without spaces: each character is a word of its own.
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u;

const lower = (s: string) => s.normalize('NFKC').toLowerCase();

/** The words of a free text, lower-cased, each once. Numbers alone say nothing and are left out. */
export function words(text: string): string[] {
  const out = new Set<string>();
  for (const run of lower(text).match(WORD) ?? []) {
    if (UNSPACED.test(run)) {
      for (const ch of run) if (UNSPACED.test(ch)) out.add(ch);
      continue;
    }
    if (run.length < MIN_WORD || run.length > MAX_WORD) continue;
    if (/^\p{N}+$/u.test(run)) continue;
    out.add(run);
  }
  return [...out];
}

export function domainOf(address: string): string | null {
  const at = address.lastIndexOf('@');
  if (at < 0) return null;
  const domain = lower(address.slice(at + 1))
    .trim()
    .replace(/\.$/, '');
  return domain.includes('.') ? domain : null;
}

/**
 * The organisation part of a host: the last two labels, or three under a two-letter country code whose second
 * level is a short generic label (`shop.co.uk`, `x.com.au`). An approximation without the public suffix list:
 * it only groups a sender's subdomains, a miss costs one token.
 */
export function siteOf(domain: string): string {
  const labels = domain.split('.');
  if (labels.length <= 2) return domain;
  const tld = labels[labels.length - 1] ?? '';
  const second = labels[labels.length - 2] ?? '';
  const keep = tld.length === 2 && second.length <= 3 ? 3 : 2;
  return labels.slice(-keep).join('.');
}

const EMAIL_IN_TEXT = /[^\s<>"'@]+@([^\s<>"'@]+\.[^\s<>"'@]+)/;

/** True when more than 70% of a subject's letters are capitals (and there are enough letters to tell). */
export function shouting(subject: string): boolean {
  const letters = subject.match(/\p{L}/gu) ?? [];
  if (letters.length < 8) return false;
  const upper = subject.match(/\p{Lu}/gu) ?? [];
  return upper.length / letters.length > 0.7;
}

/**
 * The message's tokens, each once. Prefixes keep the fields apart (`s:` subject word, `n:` sender name word,
 * `f:` sender address, `d:` sender domain, `o:` sender organisation, `x:` a trait of the message).
 */
export function spamTokens(m: SpamMessage): string[] {
  const out = new Set<string>();
  const add = (t: string) => {
    if (out.size < MAX_TOKENS) out.add(t);
  };
  const from = lower(m.fromEmail).trim();
  const domain = domainOf(from);
  if (from) add(`f:${from}`);
  if (domain) {
    add(`d:${domain}`);
    add(`o:${siteOf(domain)}`);
  }
  for (const t of traits(m)) add(`x:${t}`);
  for (const w of words(m.subject)) add(`s:${w}`);
  for (const w of words(m.fromName)) add(`n:${w}`);
  return [...out];
}

/** Traits of a message, learned like words (`x:` tokens) and also read by the fixed heuristics. */
export function traits(m: SpamMessage): string[] {
  const out: string[] = [];
  const from = lower(m.fromEmail).trim();
  const site = domainOf(from);
  if (!m.messageId) out.push('no-message-id');
  if (m.listUnsubscribe) out.push('list');
  if (m.hasAttachments) out.push('attachment');
  if (!m.subject.trim()) out.push('no-subject');
  if (shouting(m.subject)) out.push('shouting');
  const me = lower(m.accountAddress).trim();
  if (me && !m.recipients.some((r) => lower(r).trim() === me)) out.push('not-addressed');
  if (m.recipients.length > 20) out.push('many-recipients');
  const replyTo = m.replyTo.map((r) => domainOf(r)).filter((d): d is string => d !== null);
  if (site && replyTo.some((d) => siteOf(d) !== siteOf(site))) out.push('reply-elsewhere');
  const named = EMAIL_IN_TEXT.exec(m.fromName)?.[1];
  if (named && site && siteOf(lower(named)) !== siteOf(site)) out.push('name-other-address');
  return out;
}
