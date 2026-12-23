// What an action proposes (`ai.run`, tasks and event), in words: in the conversation it is what a later question
// refers to, and what its saved copy shows.
import type { ProposedEvent, ProposedTask } from '@plimail/contract';
import { timeOptions } from '../../i18n/core.ts';
import { swissLocale } from '../../shell/swissLocale.ts';
import { whenText } from '../calendar/whenText.ts';
import { browserZone } from '../calendar/zone.ts';
import { ta } from './strings.ts';

export function dueLabel(due: ProposedTask['due']): string | null {
  if (!due) return null;
  const d = due.dateOnly ? new Date(`${due.value}T12:00:00`) : new Date(due.value);
  if (Number.isNaN(d.getTime())) return due.value;
  return due.dateOnly
    ? d.toLocaleDateString(swissLocale(), { weekday: 'long', day: 'numeric', month: 'long' })
    : d.toLocaleString(swissLocale(), {
        weekday: 'long',
        day: 'numeric',
        month: 'long',
        hour: '2-digit',
        minute: '2-digit',
        ...timeOptions(),
      });
}

export function proposedText(
  p: { tasks: readonly ProposedTask[] } | { event: ProposedEvent | null },
): string {
  if ('tasks' in p) {
    if (p.tasks.length === 0) return ta.tasks.none;
    return p.tasks
      .map((task) => {
        const due = dueLabel(task.due);
        return `- ${task.summary}${due ? ` (${ta.tasks.due(due)})` : ''}`;
      })
      .join('\n');
  }
  const e = p.event;
  return e ? [e.summary, whenText(e, browserZone()), e.location].filter(Boolean).join('\n') : ta.event.none;
}
