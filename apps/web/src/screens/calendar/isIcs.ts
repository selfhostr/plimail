/** A calendar file: its type says so, or its name when the sender gave it no type. Apart from IcsAttachment so that
 * the reading pane can ask without loading the import dialog. */
export function isIcsAttachment(a: { filename: string; type: string }): boolean {
  return /^text\/calendar\b/i.test(a.type) || /\.(ics|ical|icalendar)$/i.test(a.filename);
}
