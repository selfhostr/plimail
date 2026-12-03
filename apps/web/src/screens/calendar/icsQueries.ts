import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../../app/api.ts';
import { icsRoute } from './localRoutes.ts';

/** Reads an .ics file (or part of a mail) in the calendar chosen: a preview with `dryRun`, then the import. */
export function useImportIcs() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (v: { calendarId: string; ics: string; dryRun: boolean }) =>
      api.call(icsRoute.import, { params: { id: v.calendarId }, body: { ics: v.ics, dryRun: v.dryRun } }),
    onSuccess: (report) => {
      if (report.dryRun) return;
      void client.invalidateQueries({ queryKey: ['calendar.listEvents'] });
      void client.invalidateQueries({ queryKey: ['calendar.listCalendars'] });
    },
  });
}

export const MAX_ICS_BYTES = 5_000_000;

/** The text of a file the user picked. */
export function readText(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(reader.error ?? new Error('read'));
    reader.readAsText(file);
  });
}

/** True for something that reads like a calendar: the BEGIN:VCALENDAR line a .ics starts with. */
export function looksLikeIcs(text: string): boolean {
  return /^\s*BEGIN:VCALENDAR/i.test(text);
}
