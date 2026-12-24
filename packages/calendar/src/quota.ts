// Limits over many resources. Each one is bounded alone (icalEvents.ts), but a user may have thousands of
// them, from a file or a feed, each with an occurrence a minute.
import { CHARS_PER_STEP, detailsCost, EXPANSION_STEPS, type Occurrence } from './icalEvents.ts';
import type { Budget } from './icalGuard.ts';

/** Steps the resources of one user may take together in one pass, a few seconds of work. */
export const TOTAL_STEPS = 3_000_000;
/** What each one still gets after that: enough for an ordinary event, not for a costly rule. */
export const REDUCED_STEPS = 1000;

/** The steps of many resources read one after the other. `take` before each one, on the same quota. */
export class StepQuota {
  #left: number;
  #current: Budget | null = null;
  #given = 0;

  constructor(total = TOTAL_STEPS) {
    this.#left = total;
  }

  /** The budget of the next resource. What the one before spent is counted now. */
  take(): Budget {
    if (this.#current) this.#left -= this.#given - this.#current.left;
    this.#given = this.#left > 0 ? EXPANSION_STEPS : REDUCED_STEPS;
    this.#current = { left: this.#given };
    return this.#current;
  }
}

/** The most occurrences of one answer: a month of ordinary calendars holds a few hundred. */
export const MAX_OCCURRENCES = 50_000;
/** Occurrences every resource may give: one a day over the largest window, and more. */
export const OCCURRENCES_EACH = 500;
/** What the resources that go past that share, so a rule of every minute does not take the place of the others. */
export const DENSE_OCCURRENCES = 20_000;
/** The most text of one answer, in characters. */
export const MAX_OCCURRENCE_CHARS = 64_000_000;

/** The occurrences one answer may hold, over all the resources it reads. */
export class OccurrenceQuota {
  readonly #steps: StepQuota;
  #left: number;
  #dense: number;
  #chars = MAX_OCCURRENCE_CHARS;
  /** Set once an occurrence was left out. */
  truncated = false;

  constructor({
    occurrences = MAX_OCCURRENCES,
    dense = DENSE_OCCURRENCES,
    steps = TOTAL_STEPS,
  }: { occurrences?: number; dense?: number; steps?: number } = {}) {
    this.#left = occurrences;
    this.#dense = dense;
    this.#steps = new StepQuota(steps);
  }

  get #most(): number {
    return Math.min(this.#left, OCCURRENCES_EACH + this.#dense);
  }

  /** Options for expanding the next resource: one occurrence more than may be kept tells there were more. */
  next(): { limit: number; steps: Budget } {
    return { limit: this.#most + 1, steps: this.#steps.take() };
  }

  /** Those of a resource's occurrences the answer keeps, in the order given. */
  keep(found: Occurrence[]): Occurrence[] {
    const kept: Occurrence[] = [];
    for (const occ of found.slice(0, this.#most)) {
      const chars = detailsCost(occ) * CHARS_PER_STEP;
      if (chars > this.#chars) break;
      this.#chars -= chars;
      kept.push(occ);
    }
    if (kept.length < found.length) this.truncated = true;
    this.#left -= kept.length;
    this.#dense -= Math.max(0, kept.length - OCCURRENCES_EACH);
    return kept;
  }
}
