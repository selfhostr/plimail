import { createHash } from 'node:crypto';
import type { Logger } from '@plimail/core';

/**
 * What the MIME parser (and the sanitizer) gave up on or guessed, as a short stable name. The warning text itself
 * can carry mail content (a filename, a charset label), so only the kind is ever logged or counted.
 */
export type ParseWarningKind =
  | 'unknown-charset'
  | 'base64-invalid'
  | 'base64-stray-chars'
  | 'multipart-unclosed'
  | 'multipart-empty'
  | 'nesting-too-deep'
  | 'attachment-unlocated'
  | 'text-undecodable'
  | 'html-too-large'
  | 'html-sanitized-degraded'
  | 'truncated-warnings'
  | 'other';

const RULES: [RegExp, ParseWarningKind][] = [
  [/charset ".*" is unknown/s, 'unknown-charset'],
  [/not base64; showing it as received/, 'base64-invalid'],
  [/base64 body has characters outside base64/, 'base64-stray-chars'],
  [/is missing its closing boundary/, 'multipart-unclosed'],
  [/has no part delimited by its boundary/, 'multipart-empty'],
  [/MIME nesting deeper than/, 'nesting-too-deep'],
  [/could not be located in the MIME tree/, 'attachment-unlocated'],
  [/text that could not be decoded/, 'text-undecodable'],
  [/^sanitizeEmail: .*too many tags/s, 'html-too-large'],
  [/^sanitizeEmail:/, 'html-sanitized-degraded'],
  [/^further warnings omitted$/, 'truncated-warnings'],
];

export function classifyWarning(message: string): ParseWarningKind {
  for (const [re, kind] of RULES) if (re.test(message)) return kind;
  return 'other';
}

/** A short digest of the Message-ID: enough to find the mail in the database, useless to read the header back. */
export function hashMessageId(messageId: string | null | undefined): string | null {
  if (!messageId) return null;
  return createHash('sha256').update(messageId.trim().toLowerCase()).digest('hex').slice(0, 12);
}

export interface ParsedMailRef {
  accountId: string;
  folder: string;
  uid: number | string;
  messageId?: string | null;
}

export interface ParseWarningReporterOptions {
  log: Pick<Logger, 'warn'>;
  /** Log lines allowed per minute across the process. Default 30. */
  maxLogsPerMinute?: number;
  /** Mails remembered for the once-per-mail rule; the oldest is forgotten past this. Default 5000. */
  maxRemembered?: number;
  now?: () => number;
}

export type ParseWarningCounts = Partial<Record<ParseWarningKind, number>>;

export function createParseWarningReporter(opts: ParseWarningReporterOptions) {
  const { log } = opts;
  const perMinute = opts.maxLogsPerMinute ?? 30;
  const maxRemembered = opts.maxRemembered ?? 5000;
  const now = opts.now ?? Date.now;
  const seen = new Set<string>();
  const counts = new Map<string, ParseWarningCounts>();
  let windowStart = now();
  let logged = 0;
  let suppressed = 0;
  let suppressedTotal = 0;

  const bump = (accountId: string, kinds: ParseWarningCounts) => {
    const into = counts.get(accountId) ?? {};
    for (const [k, n] of Object.entries(kinds) as [ParseWarningKind, number][]) into[k] = (into[k] ?? 0) + n;
    counts.set(accountId, into);
  };

  return {
    /**
     * Counts each warning kind and logs at most once per mail per process, within a global per-minute budget.
     * A log dropped by the budget is counted, and the next log that goes out carries that count.
     */
    report(ref: ParsedMailRef, warnings: readonly string[]): void {
      if (warnings.length === 0) return;
      const kinds: ParseWarningCounts = {};
      for (const w of warnings) {
        const k = classifyWarning(w);
        kinds[k] = (kinds[k] ?? 0) + 1;
      }
      const messageIdHash = hashMessageId(ref.messageId);
      const key = `${ref.accountId}\0${ref.folder}\0${ref.uid}\0${messageIdHash ?? ''}`;
      if (seen.has(key)) return; // counted once per mail, like the log
      seen.add(key);
      if (seen.size > maxRemembered) {
        const oldest = seen.values().next().value;
        if (oldest !== undefined) seen.delete(oldest);
      }
      bump(ref.accountId, kinds);

      const t = now();
      if (t - windowStart >= 60_000) {
        windowStart = t;
        logged = 0;
      }
      if (logged >= perMinute) {
        suppressed++;
        suppressedTotal++;
        return;
      }
      logged++;
      const fields: Record<string, unknown> = {
        accountId: ref.accountId,
        folder: ref.folder,
        uid: ref.uid,
        messageIdHash,
        kinds,
      };
      if (suppressed > 0) {
        fields.suppressedSinceLastLog = suppressed;
        suppressed = 0;
      }
      log.warn(fields, 'mail parsed with warnings: some of it was guessed or given up on');
    },
    /** Warnings seen since start, per kind, for one account. */
    counts(accountId: string): ParseWarningCounts {
      return { ...(counts.get(accountId) ?? {}) };
    },
    /** Logs dropped by the per-minute cap since start. */
    suppressedTotal: () => suppressedTotal,
  };
}

export type ParseWarningReporter = ReturnType<typeof createParseWarningReporter>;
