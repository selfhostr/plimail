import type { Ctx } from './types.ts';

/** Path of the run's calendar on the CalDAV server (Radicale in e2e/legacy). */
export function calendarPath(ctx: Ctx): string {
  return `${ctx.env.caldav.user}/contract-${ctx.runId}/`;
}

/** The iCalendar UID of the event planted on the server, where the lab user is an invited attendee. */
export function plantedUid(ctx: Ctx): string {
  return `planted.${ctx.runId}@contract.plimail.test`;
}

function icalDate(date: Date): string {
  return date
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}/, '');
}

async function dav(ctx: Ctx, method: string, path: string, body?: string, type?: string): Promise<number> {
  const { hostUrl, user, password } = ctx.env.caldav;
  let response: Response;
  try {
    response = await fetch(new URL(path, hostUrl), {
      method,
      headers: {
        authorization: `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`,
        ...(type ? { 'content-type': type } : {}),
      },
      body,
    });
  } catch (error) {
    throw new Error(`CalDAV server ${hostUrl} unreachable (${String(error)}): see e2e/README.md`);
  }
  await response.arrayBuffer();
  return response.status;
}

/**
 * Makes the run's calendar on the CalDAV server, with one event organized by someone else that
 * invites the lab user: the backend imports both when the account is added.
 */
export async function plantCalendar(ctx: Ctx): Promise<void> {
  if (ctx.store.has('caldav:planted')) return;
  const path = calendarPath(ctx);
  const made = await dav(ctx, 'MKCALENDAR', path);
  if (made !== 201) throw new Error(`MKCALENDAR ${path} answered ${made}`);
  const start = new Date(Date.now() + 3 * 86400_000);
  const ics = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Plimail contract tests//EN',
    'BEGIN:VEVENT',
    `UID:${plantedUid(ctx)}`,
    `DTSTAMP:${icalDate(new Date())}`,
    `DTSTART:${icalDate(start)}`,
    `DTEND:${icalDate(new Date(start.getTime() + 3600_000))}`,
    `SUMMARY:Contract planted ${ctx.runId}`,
    'ORGANIZER;CN=Contract Sender:mailto:sender@contract.plimail.test',
    `ATTENDEE;RSVP=TRUE;PARTSTAT=NEEDS-ACTION:mailto:${ctx.account.email}`,
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ].join('\r\n');
  const put = await dav(ctx, 'PUT', `${path}planted.ics`, ics, 'text/calendar; charset=utf-8');
  if (put !== 201) throw new Error(`PUT of the planted event answered ${put}`);
  ctx.store.set('caldav:planted', true);
}
