// What came with an iCalendar object someone else wrote (an invitation, an imported file) and is not to be acted on
// as if the user had written it: its alarms, and the guests nobody here invited. Line by line on the unfolded text,
// before it is written to the calendar server (specs/api/calendar.md#what-others-wrote).

const unfold = (text: string) => text.replace(/\r?\n[ \t]/g, '');

/** Alarms kept on one imported event or exception. */
export const IMPORT_ALARMS_MAX = 5;

/** The object with only the alarms `keep` accepts, `lines` being those of one VALARM. */
function filterAlarms(ical: string, keep: (lines: string[], before: number) => boolean): string {
  const out: string[] = [];
  let alarm: string[] | null = null;
  let kept = 0;
  for (const line of unfold(ical).split(/\r?\n/)) {
    const up = line.trim().toUpperCase();
    if (up === 'BEGIN:VEVENT') kept = 0;
    if (up === 'BEGIN:VALARM') alarm = [];
    if (!alarm) {
      out.push(line);
      continue;
    }
    alarm.push(line);
    if (up !== 'END:VALARM') continue;
    if (keep(alarm, kept)) {
      kept++;
      out.push(...alarm);
    }
    alarm = null;
  }
  return out.join('\r\n');
}

/** An invitation without the alarms its sender wrote: the reminders of a meeting are the user's. */
export const withoutAlarms = (ical: string): string => filterAlarms(ical, () => false);

/** An imported event with the alarms that only show or sound, a few at most: none that mails or runs something. */
export const withSafeAlarms = (ical: string): string =>
  filterAlarms(
    ical,
    (lines, before) =>
      before < IMPORT_ALARMS_MAX &&
      lines.some((l) => /^ACTION(?:;[^:]*)?:(?:DISPLAY|AUDIO)\s*$/i.test(l)) &&
      !lines.some((l) => /^ACTION(?:;[^:]*)?:(?!(?:DISPLAY|AUDIO)\s*$)/i.test(l)),
  );

const MARK = 'X-PLIMAIL-IMPORTED';
const ATTENDEE = /^ATTENDEE((?:;(?:[^:;"]|"[^"]*")*)*):(.*)$/i;
const MARKED = new RegExp(`;${MARK}=`, 'i');

/**
 * Marks every guest of an imported event as come with the file (`X-PLIMAIL-IMPORTED` on the ATTENDEE): Plimail never
 * mails them, even when the file names the user as the organizer. A guest line that cannot be read is dropped.
 */
export function markImportedGuests(ical: string): string {
  return unfold(ical)
    .split(/\r?\n/)
    .flatMap((line) => {
      if (!/^ATTENDEE[;:]/i.test(line)) return [line];
      const m = ATTENDEE.exec(line);
      if (!m) return [];
      const params = (m[1] ?? '').replace(new RegExp(`;${MARK}=(?:"[^"]*"|[^;:"]*)`, 'gi'), '');
      return [`ATTENDEE${params};${MARK}=1:${m[2]}`];
    })
    .join('\r\n');
}

/** The addresses of the guests that came with an imported file, lower case. */
export function importedGuests(ical: string): Set<string> {
  const out = new Set<string>();
  if (!ical.toUpperCase().includes('X-PLIMAIL-')) return out;
  for (const line of unfold(ical).split(/\r?\n/)) {
    const m = ATTENDEE.exec(line);
    if (!m || !MARKED.test(m[1] ?? '')) continue;
    out.add(
      (m[2] ?? '')
        .trim()
        .replace(/^mailto:/i, '')
        .trim()
        .toLowerCase(),
    );
  }
  return out;
}
