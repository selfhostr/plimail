// Completing a recurring task. RFC 5545 makes a recurring VTODO a series anchored at its DTSTART
// (or, for clients that write none, its DUE): completing the current instance moves the series on
// to its next instance, rather than closing every instance at once. So the anchor moves to the next
// instance the RRULE, RDATE and EXDATE give, the other date keeps its distance to it (the instance
// duration, 3.8.5.3), and the task goes back to NEEDS-ACTION. A COUNT is decremented, as the series
// now starts one instance later. With no next instance, the task is completed for good.
//
// The next instance follows the current one, not the completion date: a daily task completed three
// days late is due the day after its previous due date, as every instance has to be done.

import ICAL from 'ical.js';
import { masterTodo, parseRoot, parseTask, type Task, TaskFormatError } from './vtodo.ts';

type Time = InstanceType<typeof ICAL.Time>;

// Instances walked past the anchor before giving up: EXDATEs can hide many in a row.
const MAX_STEPS = 10_000;

export type CompletionResult = {
  ical: string;
  task: Task;
  /** True when a recurring task moved to its next instance, false when it is completed. */
  advanced: boolean;
};

const utcNow = (now: Date): Time => ICAL.Time.fromJSDate(now, true);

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
    const expansion = new ICAL.RecurExpansion({ component: todo, dtstart: anchor });
    for (let i = 0; i < MAX_STEPS; i++) {
      const occurrence = expansion.next();
      if (!occurrence) break;
      if (occurrence.compare(anchor) > 0) {
        next = occurrence;
        break;
      }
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
  anchorProp.setValue(next);
  if (rruleProp) {
    const rule = rruleProp.getFirstValue() as InstanceType<typeof ICAL.Recur>;
    if (rule.count) {
      rule.count -= 1;
      rruleProp.setValue(rule);
    }
  }
  todo.updatePropertyWithValue('status', 'NEEDS-ACTION');
  todo.removeAllProperties('completed');
  todo.removeAllProperties('percent-complete');
  const ical = root.toString();
  return { ical, task: parseTask(ical) as Task, advanced: true };
}
