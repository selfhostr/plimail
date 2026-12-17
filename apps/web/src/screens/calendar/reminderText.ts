// When an event of a reminder starts, in words: the toast and the desktop notification say it the same way.
import { locale } from '../../i18n/core.ts';
import { tr } from './moreStrings.ts';
import { browserZone, timeLabel } from './zone.ts';

/** "Commence dans 15 minutes (09:15)", "Commence maintenant", "A commencé il y a 5 minutes", or the day of an all-day event. */
export function reminderWhen(start: Date, allDay: boolean, now: Date): string {
  const minutes = Math.round((start.getTime() - now.getTime()) / 60_000);
  if (allDay)
    return tr.notice.soon(
      new Intl.DateTimeFormat(locale(), { weekday: 'long', day: 'numeric', month: 'long' }).format(start),
    );
  if (minutes > 0)
    return tr.notice.soon(
      new Intl.RelativeTimeFormat(locale(), { numeric: 'always' }).format(minutes, 'minute') +
        ` (${timeLabel(start, browserZone())})`,
    );
  if (minutes === 0) return tr.notice.now;
  return tr.notice.started(
    new Intl.RelativeTimeFormat(locale(), { numeric: 'always' }).format(minutes, 'minute'),
  );
}
