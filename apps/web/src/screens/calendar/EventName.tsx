import type { CSSProperties } from 'react';
import type { Occurrence } from '../../app/api.ts';
import { useActions } from './actions.ts';
import { eventColor } from './color.ts';
import s from './EventName.module.css';
import { dotsOf, type Shown } from './merge.ts';
import { listText } from './zone.ts';

/** The square of a calendar's colour, before a line that has no tint of its own. */
export function Mark({ of: o }: { of: Occurrence }) {
  const { calendarOf } = useActions();
  return (
    <span
      aria-hidden="true"
      className={s.mark}
      style={{ '--mark': eventColor(o, calendarOf(o.calendarId)) } as CSSProperties}
    />
  );
}

/** "Perso et Famille": the calendars that hold what is drawn, in words. */
export function useCalendarNames(): (o: Shown) => string {
  const { calendarOf } = useActions();
  return (o) => {
    const calendars = dotsOf(o).map((part) => calendarOf(part.calendarId));
    return listText(calendars.map((c) => c?.displayName ?? c?.name ?? '').filter(Boolean));
  };
}
