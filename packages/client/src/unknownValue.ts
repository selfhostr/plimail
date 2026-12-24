// A client can be older than its server: a tab left open during an update, an installed app not yet reloaded. What
// a later server adds to a closed list of the contract (a kind of notification, a reason, a status) is then a value
// this version does not know, in an answer or an event that is right in everything else.
import type { z } from 'zod';

type Issue = z.core.$ZodIssue;

function at(data: unknown, path: readonly PropertyKey[]): unknown {
  let value = data;
  for (const key of path) value = (value as Record<PropertyKey, unknown> | null | undefined)?.[key];
  return value;
}

function isUnknownValue(data: unknown, issue: Issue): boolean {
  const value = at(data, issue.path);
  if (issue.code === 'invalid_value') return typeof value === 'string';
  if (issue.code !== 'invalid_union') return false;
  // A union told apart by a field (`kind`, `type`): the field holds a word of no branch.
  if (issue.discriminator !== undefined && issue.errors.length === 0) {
    return typeof at(value, [issue.discriminator]) === 'string';
  }
  return issue.errors.some((branch) => onlyUnknownValues(value, branch));
}

/** Whether `issues`, found in `data`, are all words missing from a closed list: nothing absent, no wrong type. */
export function onlyUnknownValues(data: unknown, issues: readonly Issue[]): boolean {
  return issues.length > 0 && issues.every((issue) => isUnknownValue(data, issue));
}
