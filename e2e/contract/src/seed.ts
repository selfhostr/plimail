/**
 * The messages the run appends to the lab INBOX before calling the routes. Every subject carries
 * the run id, so fixtures find their own messages with `seeded()` (see fixtures/helpers.ts).
 */
export const SEED_KEYS = [
  'plain',
  'html',
  'attachment',
  // Attachments of every previewable kind (PDF, PNG) and the ones that must not be (SVG).
  'media',
  // An HTML body with an inline image (cid), a remote image and a dark-scheme style: what the render route sanitizes.
  'rich',
  'reply',
  // Asks for a read receipt (Disposition-Notification-To).
  'receipt',
  // A meeting request to the lab address, a week ahead: an open invitation.
  'invitation',
  // Plain messages that write and destroy cases use up, one each: add one when a case needs it.
  'spare-move',
  'spare-move-thread',
  'spare-archive',
  'spare-bulk-delete',
  'spare-delete',
  'spare-spam',
  'spare-snooze',
] as const;

export type SeedKey = (typeof SEED_KEYS)[number];

/** The reply's subject is `Re: ` + the plain one's: find seeded messages by Message-ID. */
export function seedSubject(runId: string, key: SeedKey): string {
  return `[contract ${runId}] ${key}`;
}

export function seedMessageId(runId: string, key: SeedKey): string {
  return `<${key}.${runId}@contract.plimail.test>`;
}

/** A one-page PDF, small enough to read at a glance (the preview serves it as is). */
const PDF = [
  '%PDF-1.4',
  '1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj',
  '2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj',
  '3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj',
  'trailer<</Root 1 0 R/Size 4>>',
  '%%EOF',
  '',
].join('\n');
const SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><script>alert(1)</script><rect width="8" height="8"/></svg>';

/** The iCalendar UID of the seeded invitation. */
export function invitationUid(runId: string): string {
  return `meeting.${runId}@contract.plimail.test`;
}

/** iCalendar UTC date-time, e.g. 20261208T140000Z. */
function icalDate(date: Date): string {
  return date
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}/, '');
}

/**
 * The date of a seeded message, as its Date header and its INTERNALDATE (which the backends list by).
 * The thread opener is a minute older than its reply: on equal dates, which of the two a threaded list
 * shows is decided by a random row id, on both backends (specs/api/mail-read.md, threaded rows).
 */
export function seedDate(key: SeedKey, now: Date): Date {
  return key === 'plain' ? new Date(now.getTime() - 60_000) : now;
}

export function seedMessages(runId: string, to: string, now = new Date()): string[] {
  const dateOf = (key: SeedKey) => seedDate(key, now).toUTCString().replace('GMT', '+0000');
  const head = (key: SeedKey, extra: string[] = []) =>
    [
      'From: Contract Sender <sender@contract.plimail.test>',
      `To: ${to}`,
      `Subject: ${key === 'reply' ? `Re: ${seedSubject(runId, 'plain')}` : seedSubject(runId, key)}`,
      `Date: ${dateOf(key)}`,
      `Message-ID: ${seedMessageId(runId, key)}`,
      'MIME-Version: 1.0',
      ...extra,
    ].join('\r\n');
  const boundary = `b-${runId}`;
  const pixel =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  return [
    `${head('plain', ['Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: 8bit'])}\r\n\r\nHello from the contract tests.\r\nSecond line, with é.\r\n`,
    `${head('html', ['Content-Type: text/html; charset=utf-8', 'List-Unsubscribe: <mailto:unsubscribe@contract.plimail.test>'])}\r\n\r\n<p>Hello <b>html</b> <a href="https://example.com/">link</a></p>\r\n`,
    [
      head('attachment', [`Content-Type: multipart/mixed; boundary="${boundary}"`]),
      '',
      `--${boundary}`,
      'Content-Type: text/plain; charset=utf-8',
      '',
      'See the attachments.',
      `--${boundary}`,
      'Content-Type: text/plain; charset=utf-8; name="notes.txt"',
      'Content-Disposition: attachment; filename="notes.txt"',
      '',
      'attachment body',
      `--${boundary}`,
      'Content-Type: image/png; name="pixel.png"',
      'Content-Disposition: attachment; filename="pixel.png"',
      'Content-Transfer-Encoding: base64',
      '',
      pixel,
      `--${boundary}--`,
      '',
    ].join('\r\n'),
    [
      head('media', [`Content-Type: multipart/mixed; boundary="m-${runId}"`]),
      '',
      `--m-${runId}`,
      'Content-Type: text/plain; charset=utf-8',
      '',
      'A PDF, a PNG and an SVG.',
      `--m-${runId}`,
      'Content-Type: application/pdf; name="report.pdf"',
      'Content-Disposition: attachment; filename="report.pdf"',
      'Content-Transfer-Encoding: base64',
      '',
      Buffer.from(PDF).toString('base64'),
      `--m-${runId}`,
      'Content-Type: image/png; name="pixel.png"',
      'Content-Disposition: attachment; filename="pixel.png"',
      'Content-Transfer-Encoding: base64',
      '',
      pixel,
      `--m-${runId}`,
      'Content-Type: image/svg+xml; name="icon.svg"',
      'Content-Disposition: attachment; filename="icon.svg"',
      'Content-Transfer-Encoding: base64',
      '',
      Buffer.from(SVG).toString('base64'),
      `--m-${runId}--`,
      '',
    ].join('\r\n'),
    [
      head('rich', [`Content-Type: multipart/related; boundary="r-${runId}"`]),
      '',
      `--r-${runId}`,
      'Content-Type: text/html; charset=utf-8',
      '',
      '<html><head><style>p{color:#222}@media (prefers-color-scheme: dark){p{color:#eee}}</style></head>',
      '<body><p>Rich <i>body</i> with <img src="cid:logo@contract" alt="logo">',
      `and <img src="https://images.contract.plimail.test/hero-${runId}.png" alt="remote"></p>`,
      '<script>alert(1)</script></body></html>',
      `--r-${runId}`,
      'Content-Type: image/png; name="logo.png"',
      'Content-ID: <logo@contract>',
      'Content-Disposition: inline; filename="logo.png"',
      'Content-Transfer-Encoding: base64',
      '',
      pixel,
      `--r-${runId}--`,
      '',
    ].join('\r\n'),
    `${head('reply', [
      `In-Reply-To: ${seedMessageId(runId, 'plain')}`,
      `References: ${seedMessageId(runId, 'plain')}`,
      'Content-Type: text/plain; charset=utf-8',
    ])}\r\n\r\nA reply in the same thread.\r\n`,
    `${head('receipt', ['Content-Type: text/plain; charset=utf-8', 'Disposition-Notification-To: sender@contract.plimail.test'])}\r\n\r\nPlease confirm you read this.\r\n`,
    [
      head('invitation', [`Content-Type: multipart/alternative; boundary="cal-${runId}"`]),
      '',
      `--cal-${runId}`,
      'Content-Type: text/plain; charset=utf-8',
      '',
      'You are invited to the contract meeting.',
      `--cal-${runId}`,
      'Content-Type: text/calendar; charset=utf-8; method=REQUEST',
      '',
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//Plimail contract tests//EN',
      'METHOD:REQUEST',
      'BEGIN:VEVENT',
      `UID:${invitationUid(runId)}`,
      `DTSTAMP:${icalDate(now)}`,
      `DTSTART:${icalDate(new Date(now.getTime() + 7 * 86400_000))}`,
      `DTEND:${icalDate(new Date(now.getTime() + 7 * 86400_000 + 3600_000))}`,
      `SUMMARY:Contract meeting ${runId}`,
      'ORGANIZER;CN=Contract Sender:mailto:sender@contract.plimail.test',
      `ATTENDEE;RSVP=TRUE;PARTSTAT=NEEDS-ACTION:mailto:${to}`,
      'END:VEVENT',
      'END:VCALENDAR',
      `--cal-${runId}--`,
      '',
    ].join('\r\n'),
    ...SEED_KEYS.filter((key) => key.startsWith('spare-')).map(
      (key) => `${head(key, ['Content-Type: text/plain; charset=utf-8'])}\r\n\r\nSpare message ${key}.\r\n`,
    ),
  ];
}
