import { config } from './config.ts';
import { appendMessages } from './imap-seed.ts';

export const SEED = [
  {
    subject: 'Lab report question',
    from: 'boss@lab.test',
    body: 'Hello, could you send me the lab report for sample 42?',
  },
  { subject: 'Archive me', from: 'news@lab.test', body: 'Please move this message to the Archive folder.' },
  { subject: 'Delete me', from: 'spam@lab.test', body: 'This message should be deleted.' },
  {
    subject: 'Quarterly meeting agenda',
    from: 'pm@lab.test',
    body: 'The agenda for the quarterly meeting is attached.',
  },
];

/**
 * The folders the journey reads or fills, emptied before each run so that both backends start from the
 * same mailbox: what an earlier run (or the render differential, which shares u6/u7) left would change
 * the lists and the search results.
 */
export const RESET_FOLDERS = ['INBOX', 'Archive', 'Sent', 'Drafts', 'Trash', 'Junk'];

/** Empty the journey's folders (unless `LAB_RESET=0`), then put its four messages in the lab INBOX. */
export async function seedMailbox(): Promise<void> {
  // The backends date a message by its INTERNALDATE, and replace one in the future by the time they see
  // it: one fixed past date per message (in SEED order), or the four tie and the list order changes from
  // run to run. Fixed, not relative to now: the reply quotes the date and time of the message, so a moving
  // date makes two recordings differ.
  const dates = SEED.map((_, i) => new Date(Date.UTC(2026, 0, 1 + i, 10, 0, 0)));
  await appendMessages({
    ...config.imapSeed,
    empty: config.resetMailbox ? RESET_FOLDERS : [],
    messages: SEED.map(
      (m, i) =>
        `From: ${m.from}\nTo: ${config.mail.address}\nSubject: ${m.subject}\nMessage-ID: <har-${i}@lab.test>\n` +
        `Date: ${dates[i]?.toUTCString().replace('GMT', '+0000')}\nContent-Type: text/plain; charset=utf-8\n\n${m.body}\n`,
    ),
    internalDates: dates.map(imapDate),
  });
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** IMAP date-time (RFC 3501), in UTC: `01-Dec-2026 10:00:00 +0000`. */
export function imapDate(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getUTCDate())}-${MONTHS[d.getUTCMonth()]}-${d.getUTCFullYear()} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())} +0000`;
}

/** Create the CalDAV calendar the event is written to (the lab has no CalDAV server: e2e/legacy runs Radicale). */
export async function ensureCalendar(hostUrl: string): Promise<void> {
  const auth = Buffer.from(`${config.caldavUser}:${config.caldavPassword}`).toString('base64');
  const res = await fetch(hostUrl, {
    method: 'MKCALENDAR',
    headers: { authorization: `Basic ${auth}`, 'content-type': 'application/xml' },
    body:
      '<?xml version="1.0"?><C:mkcalendar xmlns:C="urn:ietf:params:xml:ns:caldav" xmlns="DAV:"><set><prop>' +
      '<displayname>Lab</displayname><C:supported-calendar-component-set><C:comp name="VEVENT"/>' +
      '</C:supported-calendar-component-set></prop></set></C:mkcalendar>',
  });
  // 201 created; 405 or 409 when it already exists.
  if (![201, 405, 409].includes(res.status)) throw new Error(`MKCALENDAR ${hostUrl} failed: ${res.status}`);
}

/** How many lab Mailpit messages carry this subject (the lab is shared, so compare before and after). */
export async function countSentMail(subject: string): Promise<number> {
  const res = await fetch(
    `${config.mailpitURL}/api/v1/search?query=${encodeURIComponent(`subject:"${subject}"`)}`,
  );
  return ((await res.json()) as { messages_count?: number }).messages_count ?? 0;
}

/** Wait until Mailpit holds more messages with this subject than `before` (proves the reply was really sent). */
export async function waitForSentMail(subject: string, before: number, timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if ((await countSentMail(subject)) > before) return;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`Mailpit never received "${subject}"`);
}
