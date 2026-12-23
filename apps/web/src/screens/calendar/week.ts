import { useRouterState } from '@tanstack/react-router';
import { addDays, addMonths, isoDay, parseIsoDay, startOfMonth, startOfWeek, wall } from './zone.ts';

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

export type View = 'day' | 'week' | 'month' | 'list';

/** The days the list view reads ahead. */
export const LIST_DAYS = 30;

/** The days after the one on show that the panel of the day view looks into. */
export const NEXT_DAYS = 14;

/** The search of `/calendar`: `week` is the day shown (any day of the week or month), `view` the layout. */
/** `open` is the id of an occurrence whose details come up as the agenda shows it (from a search). */
export type AgendaSearch = { week?: string; view?: 'day' | 'month' | 'list'; new?: '1'; open?: string };

export function parseAgendaSearch(search: Record<string, unknown>): AgendaSearch {
  const out: AgendaSearch = {};
  if (typeof search.week === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(search.week)) out.week = search.week;
  if (search.view === 'day' || search.view === 'month' || search.view === 'list') out.view = search.view;
  if (search.new === '1' || search.new === 1) out.new = '1';
  if (typeof search.open === 'string' && search.open.length > 0 && search.open.length <= 200)
    out.open = search.open;
  return out;
}

export function useAgendaSearch(): AgendaSearch {
  return useRouterState({ select: (st) => st.location.search as AgendaSearch });
}

export function useView(): View {
  return useAgendaSearch().view ?? 'week';
}

/** The day the agenda is centred on: the one asked for, else today. */
export function anchorOf(param: unknown, now: Date, zone: string): Date {
  return (typeof param === 'string' ? parseIsoDay(param) : null) ?? wall(now, zone).day;
}

/** The search that shows `day` in `view`; the week view and today are the defaults and leave no trace. */
export function searchFor(view: View, day: Date | null): AgendaSearch {
  return { ...(day ? { week: isoDay(day) } : {}), ...(view === 'week' ? {} : { view }) };
}

/**
 * The days a view lays out, from its first one: a day, a week, or the whole weeks that hold a month. Weeks
 * start on `firstDay` (Réglages > Agenda), Monday by default.
 */
export function viewDays(view: View, anchor: Date, firstDay = 1): { first: Date; count: number } {
  if (view === 'day') return { first: anchor, count: 1 };
  if (view === 'list') return { first: anchor, count: LIST_DAYS };
  if (view === 'week') return { first: startOfWeek(anchor, firstDay), count: 7 };
  const month = startOfMonth(anchor);
  const first = startOfWeek(month, firstDay);
  const lead = (month.getTime() - first.getTime()) / 86_400_000;
  const length = new Date(Date.UTC(month.getUTCFullYear(), month.getUTCMonth() + 1, 0)).getUTCDate();
  return { first, count: Math.ceil((lead + length) / 7) * 7 };
}

/** The anchor one step before or after: a day, a week, or a month (whose first day it lands on). */
export function stepAnchor(view: View, anchor: Date, n: number): Date {
  if (view === 'day') return addDays(anchor, n);
  if (view === 'list') return addDays(anchor, LIST_DAYS * n);
  if (view === 'week') return addDays(anchor, 7 * n);
  return addMonths(startOfMonth(anchor), n);
}

/**
 * The days to read from the server for a view. The day view reads its whole week (the strip above it says each day's
 * load) and the days after it (the panel at its right).
 */
export function fetchDays(view: View, anchor: Date, firstDay = 1): { first: Date; count: number } {
  if (view !== 'day') return viewDays(view, anchor, firstDay);
  const first = startOfWeek(anchor, firstDay);
  const lead = Math.round((anchor.getTime() - first.getTime()) / 86_400_000);
  return { first, count: Math.max(7, lead + 1 + NEXT_DAYS) };
}
