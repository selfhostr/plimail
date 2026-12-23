// The label of a day in the message list and the posts list: Aujourd’hui, Hier, then the date.
import { formatDate } from '../../i18n/core.ts';
import { dayOf } from './model.ts';
import { tc } from './strings.ts';

export function dayLabel(day: string, now = new Date()): string {
  if (day === dayOf(now.toISOString())) return tc.today;
  if (day === dayOf(new Date(now.getTime() - 86_400_000).toISOString())) return tc.yesterday;
  return formatDate(`${day}T12:00:00`, { weekday: 'long', day: 'numeric', month: 'long' });
}
