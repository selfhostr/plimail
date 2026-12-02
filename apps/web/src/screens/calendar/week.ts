import { useRouterState } from '@tanstack/react-router';
import { addDays, parseIsoDay, startOfWeek, wall } from './zone.ts';

/**
 * The first day of the week asked for by `?week=YYYY-MM-DD` (any day of it); this week when absent or invalid.
 * The week starts on `firstDay` (Réglages > Agenda), Monday by default.
 */
export function weekOf(param: unknown, now: Date, zone: string, firstDay = 1): Date {
  const asked = typeof param === 'string' ? parseIsoDay(param) : null;
  return startOfWeek(asked ?? wall(now, zone).day, firstDay);
}

export function useWeek(now: Date, zone: string, firstDay = 1): Date {
  const param = useRouterState({
    select: (st) => (st.location.search as { week?: unknown }).week,
  });
  return weekOf(param, now, zone, firstDay);
}

export function shiftWeek(monday: Date, weeks: number): Date {
  return addDays(monday, weeks * 7);
}
