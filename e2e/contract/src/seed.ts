/**
 * The messages the run appends to the lab INBOX before calling the routes. Every subject carries
 * the run id, so fixtures find their own messages with `seeded()` (see fixtures/helpers.ts).
 */
export const SEED_KEYS = [
  'plain',
  'html',
  'attachment',
  'reply',
  // Plain messages that write and destroy cases use up, one each: add one when a case needs it.
  'spare-move',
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

export function seedMessages(runId: string, to: string, now = new Date()): string[] {
  const date = now.toUTCString().replace('GMT', '+0000');
  const head = (key: SeedKey, extra: string[] = []) =>
    [
      'From: Contract Sender <sender@contract.plimail.test>',
      `To: ${to}`,
      `Subject: ${key === 'reply' ? `Re: ${seedSubject(runId, 'plain')}` : seedSubject(runId, key)}`,
      `Date: ${date}`,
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
    `${head('reply', [
      `In-Reply-To: ${seedMessageId(runId, 'plain')}`,
      `References: ${seedMessageId(runId, 'plain')}`,
      'Content-Type: text/plain; charset=utf-8',
    ])}\r\n\r\nA reply in the same thread.\r\n`,
    ...SEED_KEYS.filter((key) => key.startsWith('spare-')).map(
      (key) => `${head(key, ['Content-Type: text/plain; charset=utf-8'])}\r\n\r\nSpare message ${key}.\r\n`,
    ),
  ];
}
