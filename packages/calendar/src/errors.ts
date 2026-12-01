/** A recurrence rule or time zone definition that would take too long to expand. */
export class CostlyRecurrenceError extends Error {
  constructor(message = 'A recurrence rule is too costly to expand') {
    super(message);
    this.name = 'CostlyRecurrenceError';
  }
}

/** An event, occurrence or invitation the request names does not exist (an HTTP 404). */
export class CalendarNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CalendarNotFoundError';
  }
}

/** A refusal with a machine code the front switches on (`no_organizer`, `no_sender`, ...). */
export class CalendarCodeError extends Error {
  readonly code: string;
  constructor(message: string, code: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'CalendarCodeError';
    this.code = code;
  }
}

export const isCostly = (err: unknown): err is CostlyRecurrenceError => err instanceof CostlyRecurrenceError;
