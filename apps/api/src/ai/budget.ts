// What one person may use of the instance's account in a day (specs/api/ai.md#daily-limit). The hourly quota counts
// questions, but one question may resend a long thread and its files at each call of the model: what counts here is
// the text that goes to the provider and comes back. In memory like the other limits, a day from the first question.
import type { Meter } from './providers.ts';

/** The characters of an ordinary question, its few calls included. A longer one counts as several. */
export const QUESTION_CHARS = 50_000;
/**
 * The characters one question may use before the model has to answer with what it has: the longest thread and the
 * largest files, read again by several calls.
 */
export const MAX_QUESTION_CHARS = 1_500_000;
const DAY_MS = 86_400_000;

type Day = { used: number; until: number };

export class AiBudget {
  private readonly days = new Map<string, Day>();
  private readonly now: () => number;

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  private day(userId: string): Day {
    const t = this.now();
    const known = this.days.get(userId);
    if (known && t < known.until) return known;
    const fresh = { used: 0, until: t + DAY_MS };
    this.days.set(userId, fresh);
    return fresh;
  }

  /** Milliseconds until this person may ask again; 0 when they may now. `questions` null: no limit. */
  wait(userId: string, questions: number | null): number {
    if (questions === null) return 0;
    const day = this.day(userId);
    return day.used >= questions * QUESTION_CHARS ? day.until - this.now() : 0;
  }

  /** Counts one question at least, and what it uses beyond that. */
  meter(userId: string): Meter {
    let used = 0;
    let charged = 0;
    return {
      add: (chars) => {
        used += chars;
        const due = Math.max(used, QUESTION_CHARS);
        this.day(userId).used += due - charged;
        charged = due;
      },
    };
  }

  /** For what is not a question of the assistant (a voice note), in questions. */
  charge(userId: string, questions: number): void {
    this.day(userId).used += questions * QUESTION_CHARS;
  }
}
