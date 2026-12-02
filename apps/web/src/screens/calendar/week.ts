import { useRouterState } from '@tanstack/react-router';
import { addDays, mondayOf, parseIsoDay, wall } from './zone.ts';

/** The Monday of the week asked for by `?week=YYYY-MM-DD` (any day of it); this week when absent or invalid. */
export function weekOf(param: unknown, now: Date, zone: string): Date {
  const asked = typeof param === 'string' ? parseIsoDay(param) : null;
  return mondayOf(asked ?? wall(now, zone).day);
}

export function useWeek(now: Date, zone: string): Date {
  const param = useRouterState({
    select: (st) => (st.location.search as { week?: unknown }).week,
  });
  return weekOf(param, now, zone);
}

export function shiftWeek(monday: Date, weeks: number): Date {
  return addDays(monday, weeks * 7);
}
