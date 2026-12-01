// What to do after a header FETCH batch failed (SPEC rule 53). Pure, so the ladder is testable
// without a server: the executor feeds it failures and successes and follows its verdicts.

/** imapflow says "Command failed"; the server's own text is what tells failures apart. */
export function imapErrorText(err: unknown): string {
  if (err instanceof AggregateError) return err.errors.map(imapErrorText).join('; ');
  if (typeof err !== 'object' || err === null) return String(err);
  const e = err as { responseText?: unknown; serverResponseCode?: unknown; message?: unknown };
  const text =
    typeof e.responseText === 'string' && e.responseText ? e.responseText : String(e.message ?? '');
  return typeof e.serverResponseCode === 'string' ? `[${e.serverResponseCode}] ${text}` : text;
}

const SERVER_LIMIT =
  /\[LIMIT\]|\[UNAVAILABLE\]|\[AUTHENTICATIONFAILED\]|\[AUTHORIZATIONFAILED\]|authentication failed|invalid credentials|throttl|rate limit|too many|maximum number|connection limit|over quota|bandwidth|temporar|try again/i;

/** The server refusing service, as opposed to a message it cannot serve. Retrying UID by UID would only make it worse. */
export function isServerLimitFailure(err: unknown): boolean {
  return SERVER_LIMIT.test(imapErrorText(err));
}

export const FAILURES_BEFORE_SHRINK = 3;
export const SKIPS_BEFORE_ABORT = 3;
export const MAX_ERROR_DELAY_FACTOR = 6;

export type LadderVerdict =
  | { kind: 'retry'; delayMs: number; batchSize: number }
  /** Record this UID as unfetchable and go on without it. */
  | { kind: 'skip'; uid: number; delayMs: number }
  /** `uid`, when set, is to be recorded as unfetchable before giving up. */
  | { kind: 'abort'; reason: string; uid?: number };

export class FetchLadder {
  batchSize: number;
  private failures = 0;
  private skipped = 0;
  private readonly errorDelayMs: number;

  constructor(batchSize: number, errorDelayMs: number) {
    this.batchSize = Math.max(1, batchSize);
    this.errorDelayMs = errorDelayMs;
  }

  succeeded(): void {
    this.failures = 0;
    this.skipped = 0;
  }

  /** `firstUid` is the UID a batch of one was asking for. */
  failed(err: unknown, firstUid: number): LadderVerdict {
    this.failures++;
    const delayMs = this.errorDelayMs * Math.min(this.failures, MAX_ERROR_DELAY_FACTOR);
    if (this.failures < FAILURES_BEFORE_SHRINK) return { kind: 'retry', delayMs, batchSize: this.batchSize };
    if (this.batchSize > 1) {
      this.batchSize = Math.max(1, Math.floor(this.batchSize / 2));
      this.failures = 0;
      return { kind: 'retry', delayMs, batchSize: this.batchSize };
    }
    if (isServerLimitFailure(err)) return { kind: 'abort', reason: `server refusing: ${imapErrorText(err)}` };
    this.skipped++;
    this.failures = 0;
    if (this.skipped >= SKIPS_BEFORE_ABORT)
      return {
        kind: 'abort',
        reason: `${SKIPS_BEFORE_ABORT} UIDs in a row could not be fetched`,
        uid: firstUid,
      };
    return { kind: 'skip', uid: firstUid, delayMs };
  }
}
