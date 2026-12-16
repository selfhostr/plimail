// Completing a recurring task. RFC 5545 makes a recurring VTODO a series anchored at its DTSTART
// (or, for clients that write none, its DUE): completing the current instance moves the series on
// to its next instance, rather than closing every instance at once. So the anchor moves to the next
// instance the RRULE, RDATE and EXDATE give, the other date keeps its distance to it (the instance
// duration, 3.8.5.3), and the task goes back to NEEDS-ACTION. A COUNT loses the instances the series
// moved past, as it now starts later. With no next instance, the task is completed for good.
//
// The next instance follows the current one, not the completion date: a daily task completed three
// days late is due the day after its previous due date, as every instance has to be done.

import ICAL from 'ical.js';
import {
  guard,
  guardedIterator,
  keepsToRule,
  NEVER_TEXT,
  nextInstance,
  RecurrenceRuleError,
  ruleBudget,
  withHorizon,
} from './rrule.ts';
import { masterTodo, parseRoot, parseTask, type Task, TaskFormatError } from './vtodo.ts';

type Time = InstanceType<typeof ICAL.Time>;

// Instances walked past the anchor before giving up: EXDATEs can hide many in a row.
const MAX_STEPS = 10_000;

// The walk is bounded (src/rrule.ts): each RRULE must give an instance after the anchor within the budget
// (candidates and time, one budget for the whole completion) and the horizon, or the completion is refused
// with a RecurrenceRuleError and nothing is written. A rule another client wrote is held to the same
// bounds as one Plimail writes. An instance that breaks the months and days of every rule (ical.js moves
// 29 February to 1 March) and is no RDATE is skipped: the task never moves to a date its rule does not give.

export type CompletionResult = {
  ical: string;
  task: Task;
  /** True when a recurring task moved to its next instance, false when it is completed. */
  advanced: boolean;
};

const utcNow = (now: Date): Time => ICAL.Time.fromJSDate(now, true);

// The instances of `rule` started at `anchor` that come before `next`, the anchor itself included.
// The walk to `next` already ran under the rule budget and ended there, so this one ends too.
function passedInstances(rule: InstanceType<typeof ICAL.Recur>, anchor: Time, next: Time): number {
  try {
    const it = guardedIterator(withHorizon(rule, anchor), anchor, ruleBudget());
    let n = 0;
    for (let t = it.next(); t && t.compare(next) < 0; t = it.next()) n++;
    return n;
  } catch (err) {
    if (err instanceof RecurrenceRuleError) throw err;
    throw new RecurrenceRuleError(NEVER_TEXT, { cause: err });
  }
}

/** The task in `ics`, completed at `now`: a recurring one moves to its next instance. */
export function completeTask(ics: string, now: Date = new Date()): CompletionResult {
  const root = parseRoot(ics);
  const todo = masterTodo(root);
  if (!todo) throw new TaskFormatError('The object holds no task');
  const startProp = todo.getFirstProperty('dtstart');
  const dueProp = todo.getFirstProperty('due');
  const anchorProp = startProp ?? dueProp;
  const otherProp = startProp ? dueProp : null;
  const rruleProp = todo.getFirstProperty('rrule');
  const anchor = anchorProp?.getFirstValue();

  let next: Time | null = null;
  if (anchorProp && anchor instanceof ICAL.Time && (rruleProp || todo.hasProperty('rdate'))) {
    const budget = ruleBudget();
    const rules: InstanceType<typeof ICAL.Recur>[] = [];
    // Each rule alone first: one that never comes round is refused before the expansion turns on it.
    for (const p of todo.getAllProperties('rrule')) {
      const rule = p.getFirstValue();
      if (!(rule instanceof ICAL.Recur)) throw new RecurrenceRuleError('Invalid repeat rule');
      nextInstance(rule, anchor, budget);
      rules.push(rule);
    }
    const rdates = new Set(
      todo
        .getAllProperties('rdate')
        .flatMap((p) => p.getValues())
        .map((v) => String(v instanceof ICAL.Period ? v.start : v)),
    );
    const allowed = (t: Time) => rdates.has(t.toString()) || rules.some((r) => keepsToRule(r, anchor, t));
    try {
      const expansion = new ICAL.RecurExpansion({ component: todo, dtstart: anchor });
      // The iterators the expansion made spend the same budget; the horizon also stops the walk.
      // ruleIterators is public in ical.js but typed private.
      const iterators = (expansion as unknown as { ruleIterators: InstanceType<typeof ICAL.RecurIterator>[] })
        .ruleIterators;
      for (const it of iterators ?? []) guard(it, budget);
      const horizon = rruleProp
        ? withHorizon(rruleProp.getFirstValue() as InstanceType<typeof ICAL.Recur>, anchor).until
        : null;
      for (let i = 0; i < MAX_STEPS; i++) {
        const occurrence = expansion.next();
        if (!occurrence || (horizon && occurrence.compare(horizon) > 0)) break;
        if (occurrence.compare(anchor) > 0 && allowed(occurrence)) {
          next = occurrence;
          break;
        }
      }
    } catch (err) {
      if (err instanceof RecurrenceRuleError) throw err;
      throw new RecurrenceRuleError(NEVER_TEXT, { cause: err });
    }
  }

  todo.updatePropertyWithValue('dtstamp', utcNow(now));
  todo.updatePropertyWithValue('last-modified', utcNow(now));
  if (!next || !anchorProp || !(anchor instanceof ICAL.Time)) {
    todo.updatePropertyWithValue('status', 'COMPLETED');
    todo.updatePropertyWithValue('completed', utcNow(now));
    todo.updatePropertyWithValue('percent-complete', 100);
    const ical = root.toString();
    return { ical, task: parseTask(ical) as Task, advanced: false };
  }

  const other = otherProp?.getFirstValue();
  if (otherProp && other instanceof ICAL.Time) {
    const length = other.subtractDate(anchor);
    const moved = next.clone();
    moved.addDuration(length);
    if (other.isDate) moved.isDate = true;
    otherProp.setValue(moved);
  }
  // A COUNT loses every instance the series moved past, the ones an EXDATE hides included: COUNT
  // counts the instances of the rule, before EXDATE removes some (RFC 5545 3.8.5.3). A rule with none
  // left goes, the task then only has what its RDATEs give.
  for (const p of todo.getAllProperties('rrule')) {
    const rule = p.getFirstValue() as InstanceType<typeof ICAL.Recur>;
    if (!rule.count) continue;
    const left = rule.count - passedInstances(rule, anchor, next);
    if (left > 0) {
      rule.count = left;
      p.setValue(rule);
    } else {
      todo.removeProperty(p);
    }
  }
  anchorProp.setValue(next);
  todo.updatePropertyWithValue('status', 'NEEDS-ACTION');
  todo.removeAllProperties('completed');
  todo.removeAllProperties('percent-complete');
  // A relative reminder (TRIGGER a duration) moves with the new instance and has not rung for it: its
  // ACKNOWLEDGED (RFC 9074) belongs to the old one. An absolute one (TRIGGER;VALUE=DATE-TIME, another
  // client's) stays at its time: clearing its ACKNOWLEDGED would ring a past alarm again at once.
  for (const alarm of todo.getAllSubcomponents('valarm')) {
    if (alarm.getFirstPropertyValue('trigger') instanceof ICAL.Duration)
      alarm.removeAllProperties('acknowledged');
  }
  const ical = root.toString();
  return { ical, task: parseTask(ical) as Task, advanced: true };
}
