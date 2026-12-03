// @plimail/tasks: CalDAV task lists (VTODO). Discovery of the calendars that accept tasks,
// incremental sync (sync-collection, falling back to ctag and etags), conditional writes and
// deletes, VTODO read and write with unknown properties kept, links to a mail, and the completion
// of recurring tasks. No route here: apps/api wires it.

export * from './errors.ts';
export * from './recurrence.ts';
export * from './rrule.ts';
export * from './tasksClient.ts';
export * from './vtodo.ts';
export type { TaskList } from './xml.ts';
