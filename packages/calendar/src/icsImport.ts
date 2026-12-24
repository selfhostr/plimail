// Reading a .ics file for an import (specs/api/calendar.md#calendarimportics): one CalDAV resource per UID, a
// series with its exceptions, each with the time zones it names. The file is walked line by line with fixed
// limits (size, nesting, component count) before any of it reaches ical.js, so a hostile file costs bounded work.
import { createHash } from 'node:crypto';
import { isCostly } from './errors.ts';
import { eventLoopYielder, importPreview } from './icalEvents.ts';

/** The largest file an import takes, in characters. */
export const MAX_IMPORT_CHARS = 5_000_000;
/** The most events (UIDs) one import takes. */
export const MAX_IMPORT_EVENTS = 10_000;
/** The most components of any kind (events, exceptions, alarms, time zones and their rules) in one file. */
export const MAX_IMPORT_COMPONENTS = 100_000;
/** VCALENDAR > VEVENT > VALARM is 3; VCALENDAR > VTIMEZONE > STANDARD is 3. Anything deeper is refused. */
export const MAX_IMPORT_DEPTH = 4;
/** One event resource larger than this (an inline attachment, usually) is reported as failed. */
export const MAX_IMPORT_RESOURCE_CHARS = 1_000_000;

/**
 * The most characters of time zone definitions the resources of one file may take together: each event gets a
 * copy of the zones it names, so one large definition would be repeated once per event.
 */
export const MAX_IMPORT_ZONE_CHARS = 50_000_000;

export type IcsImportErrorCode = 'not_vcalendar' | 'malformed' | 'too_large';

/** A file the import refuses as a whole: `too_large` is a 413, the others a 400. */
export class IcsImportError extends Error {
  readonly code: IcsImportErrorCode;
  constructor(message: string, code: IcsImportErrorCode) {
    super(message);
    this.name = 'IcsImportError';
    this.code = code;
  }
}

/** One event of the file, ready to PUT. */
export type ImportCandidate = {
  ok: true;
  uid: string;
  /** The object's name in the collection: the UID when it is a safe path segment, else a hash of it. */
  name: string;
  summary: string;
  start: string;
  allDay: boolean;
  recurring: boolean;
  /** Has ATTENDEE or ORGANIZER lines (a server that schedules could mail about them). */
  scheduling: boolean;
  ical: string;
};
export type ImportRejected = { ok: false; uid: string; summary: string; reason: string };
export type ImportEntry = ImportCandidate | ImportRejected;

const unfold = (text: string) => text.replace(/\r?\n[ \t]/g, '');
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what it removes
const CONTROL = /[\x00-\x1f\x7f]+/g;
const clean = (s: string, max = 200) => s.replace(CONTROL, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

const SAFE_NAME = /^[A-Za-z0-9@._-]{1,150}$/;
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

type Block = { name: string; lines: string[] };

/** The components directly inside the file's VCALENDAR objects, refused as a whole when the file is not sound. */
function topComponents(ics: string): Block[] {
  if (ics.length > MAX_IMPORT_CHARS) throw new IcsImportError('The file may be at most 5 MB', 'too_large');
  const lines = ics.replace(/^﻿/, '').split(/\r\n|\n|\r/);
  const firstLine = lines.find((l) => l.trim() !== '');
  if (firstLine?.trim().toUpperCase() !== 'BEGIN:VCALENDAR') {
    throw new IcsImportError('This is not an iCalendar file', 'not_vcalendar');
  }
  const out: Block[] = [];
  const stack: string[] = [];
  let cur: Block | null = null;
  let components = 0;
  for (const line of lines) {
    if (line === '') continue;
    if (line[0] === ' ' || line[0] === '\t') {
      cur?.lines.push(line);
      continue;
    }
    const up = line.trimEnd().toUpperCase();
    if (up.startsWith('BEGIN:')) {
      const name = up.slice(6).trim();
      if (!stack.length && name !== 'VCALENDAR') {
        throw new IcsImportError(`${name} outside of a VCALENDAR`, 'malformed');
      }
      stack.push(name);
      if (stack.length > MAX_IMPORT_DEPTH)
        throw new IcsImportError('Components nested too deeply', 'malformed');
      if (stack.length > 1 && ++components > MAX_IMPORT_COMPONENTS) {
        throw new IcsImportError('The file has too many components', 'too_large');
      }
      if (stack.length === 2) cur = { name, lines: [line] };
      else cur?.lines.push(line);
    } else if (up.startsWith('END:')) {
      const name = up.slice(4).trim();
      if (stack[stack.length - 1] !== name) throw new IcsImportError(`Unexpected END:${name}`, 'malformed');
      cur?.lines.push(line);
      stack.pop();
      if (stack.length === 1 && cur) {
        out.push(cur);
        cur = null;
      }
    } else if (cur) {
      cur.lines.push(line);
    } else if (!stack.length) {
      throw new IcsImportError('Content outside of a VCALENDAR', 'malformed');
    }
    // Else a property of the VCALENDAR itself (VERSION, METHOD, X-WR-CALNAME): not part of any resource.
  }
  if (stack.length) throw new IcsImportError(`Missing END:${stack[stack.length - 1]}`, 'malformed');
  return out;
}

const UID_LINE = /^UID(?:;[^:\r\n]*)?:(.*)$/im;
const TZID_PARAM = /;TZID=(?:"([^"]*)"|([^:;]*))/gi;

/**
 * Splits a .ics file into one resource per UID, in file order, each read as the calendar will read it. An event
 * without a UID gets one derived from its text, so importing the same file twice still finds it a duplicate.
 * Throws `IcsImportError` for a file refused as a whole.
 */
export function splitImport(ics: string): ImportEntry[] {
  const steps = importSteps(ics);
  for (;;) {
    const r = steps.next();
    if (r.done) return r.value;
  }
}

/** splitImport for code running beside the mail engine: a large file gives the event loop back as it is read. */
export async function splitImportAsync(
  ics: string,
  pause: () => Promise<void> = eventLoopYielder(),
): Promise<ImportEntry[]> {
  const steps = importSteps(ics);
  for (;;) {
    const r = steps.next();
    if (r.done) return r.value;
    await pause();
  }
}

// Yields before each event.
function* importSteps(ics: string): Generator<void, ImportEntry[], void> {
  const zones = new Map<string, string>();
  const groups = new Map<string, string[][]>();
  for (const block of topComponents(ics)) {
    if (block.name === 'VTIMEZONE') {
      const tzid = /^TZID:(.*)$/im.exec(unfold(block.lines.join('\r\n')))?.[1]?.trim();
      if (tzid && !zones.has(tzid)) zones.set(tzid, block.lines.join('\r\n'));
      continue;
    }
    // A calendar collection holds events: tasks, journals and free/busy blocks are left out.
    if (block.name !== 'VEVENT') continue;
    let uid = UID_LINE.exec(unfold(block.lines.join('\r\n')))?.[1]?.trim() ?? '';
    let lines = block.lines;
    if (!uid) {
      uid = `${sha(lines.map((l) => l.trimEnd()).join('\n')).slice(0, 32)}@plimail-import`;
      lines = [lines[0] as string, `UID:${uid}`, ...lines.slice(1)];
    }
    const group = groups.get(uid);
    if (group) group.push(lines);
    else {
      if (groups.size >= MAX_IMPORT_EVENTS) {
        throw new IcsImportError(`The file has more than ${MAX_IMPORT_EVENTS} events`, 'too_large');
      }
      groups.set(uid, [lines]);
    }
  }
  const entries: ImportEntry[] = [];
  let zoneChars = 0;
  for (const [uid, events] of groups) {
    yield;
    const body = events.map((l) => l.join('\r\n'));
    const unfolded = unfold(body.join('\r\n'));
    const named = new Set<string>();
    for (const m of unfolded.matchAll(TZID_PARAM)) named.add((m[1] ?? m[2] ?? '').trim());
    const definitions = [...named].flatMap((id) => zones.get(id) ?? []);
    zoneChars += definitions.reduce((n, zone) => n + zone.length, 0);
    const fallback = clean(/^SUMMARY(?:;[^:\r\n]*)?:(.*)$/im.exec(unfolded)?.[1] ?? '') || clean(uid);
    if (definitions.length && zoneChars > MAX_IMPORT_ZONE_CHARS) {
      entries.push({ ok: false, uid, summary: fallback, reason: 'Event too large' });
      continue;
    }
    const ical = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//Plimail//Calendar//EN',
      'CALSCALE:GREGORIAN',
      ...definitions,
      ...body,
      'END:VCALENDAR',
      '',
    ].join('\r\n');
    if (ical.length > MAX_IMPORT_RESOURCE_CHARS) {
      entries.push({ ok: false, uid, summary: fallback, reason: 'Event too large' });
      continue;
    }
    try {
      const p = importPreview(ical);
      entries.push({
        ok: true,
        uid,
        name: SAFE_NAME.test(uid) ? uid : sha(uid).slice(0, 40),
        summary: clean(p.summary ?? ''),
        start: p.start,
        allDay: p.allDay,
        recurring: p.recurring,
        scheduling: /^(?:ATTENDEE|ORGANIZER)[;:]/im.test(unfolded),
        ical,
      });
    } catch (err) {
      const reason = isCostly(err)
        ? 'Recurrence rule too costly to read'
        : err instanceof Error && err.message === 'Unreadable start'
          ? 'Unreadable start (DTSTART)'
          : 'Unreadable event';
      entries.push({ ok: false, uid, summary: fallback, reason });
    }
  }
  return entries;
}

/**
 * Asks a server that schedules (RFC 6638) not to send anything for an imported event: `SCHEDULE-AGENT=CLIENT` on
 * its ORGANIZER and ATTENDEE lines (replacing any other value). An import is not an invitation; the lines are kept.
 */
export function withoutServerScheduling(ical: string): string {
  // Unfolded first, so parameters folded onto the next line are seen; quoted values may hold ':' and ';'.
  return unfold(ical).replace(
    /^(ORGANIZER|ATTENDEE)((?:;(?:[^:;"\r\n]|"[^"\r\n]*")*)*):/gim,
    (_all, prop: string, params: string) =>
      `${prop}${params.replace(/;SCHEDULE-AGENT=(?:"[^"]*"|[^;:]*)/gi, '')};SCHEDULE-AGENT=CLIENT:`,
  );
}
