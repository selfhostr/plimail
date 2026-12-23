// The verification mails Plimail sent and will read back itself (autoVerify.ts): for the seconds one of them is
// in the mailbox it makes no notification and no sound, on the web and on the phones. A mail is recognised by
// its account and its whole subject, which holds the eight digits of the code: no other mail is held back.
import type { EngineEvent } from '@plimail/contract';

/** How long a sent mail is remembered: its code's 30 minutes, and time for a late delivery. */
const KEEP_MS = 2 * 60 * 60_000;

type NewMessages = Extract<EngineEvent, { type: 'new_messages' }>;

export class VerificationMails {
  private readonly expected = new Map<string, Array<{ subject: string; until: number }>>();

  /** To call before the mail leaves: it may arrive before the SMTP session ends. */
  expect(accountId: string, subject: string, now = Date.now()): void {
    const kept = (this.expected.get(accountId) ?? []).filter((m) => m.until > now);
    this.expected.set(accountId, [...kept, { subject, until: now + KEEP_MS }]);
  }

  private isOurs(accountId: string, subject: string | null, now: number): boolean {
    if (!subject) return false;
    // `includes`: a server may put a tag in front ("[EXTERNAL] ...").
    return (this.expected.get(accountId) ?? []).some((m) => m.until > now && subject.includes(m.subject));
  }

  /**
   * The event with our mails out of its alerts. `pushes` also takes them out of `messages`, which is what a
   * folder other than INBOX pushes; the web keeps `messages` as is, it only refreshes its lists.
   */
  quiet<E extends EngineEvent>(event: E, opts: { pushes?: boolean } = {}, now = Date.now()): E {
    if (event.type !== 'new_messages' || !this.expected.has(event.accountId)) return event;
    const e = event as NewMessages;
    const without = <M extends { subject: string | null }>(list: M[], count: number) => {
      const kept = list.filter((m) => !this.isOurs(e.accountId, m.subject, now));
      const dropped = list.length - kept.length;
      return { kept, count: dropped === 0 ? count : Math.max(kept.length, count - dropped) };
    };
    const alerts = without(e.alertMessages, e.alertCount);
    const all = opts.pushes ? without(e.messages, e.count) : { kept: e.messages, count: e.count };
    return {
      ...e,
      alertMessages: alerts.kept,
      alertCount: alerts.count,
      messages: all.kept,
      count: all.count,
    } as unknown as E;
  }
}
