// The other side of the soak: a second IMAP client straight to the lab Dovecot (past Toxiproxy) that
// appends new mail, flags, moves and expunges, and reads the server's UIDs for the comparison.
import { ImapFlow } from 'imapflow';
import type { FolderState } from './checks.ts';

export type ImapTarget = { host: string; port: number; password: string };

export async function directClient(target: ImapTarget, user: string): Promise<ImapFlow> {
  const client = new ImapFlow({
    host: target.host,
    port: target.port,
    secure: false,
    doSTARTTLS: false,
    auth: { user, pass: target.password },
    logger: false,
  });
  client.on('error', () => {});
  await client.connect();
  return client;
}

/** One short session: at most one extra connection per account, Dovecot caps them per user and IP. */
export async function withClient<T>(
  target: ImapTarget,
  user: string,
  fn: (c: ImapFlow) => Promise<T>,
): Promise<T> {
  const client = await directClient(target, user);
  try {
    return await fn(client);
  } finally {
    await client.logout().catch(() => client.close());
  }
}

const ATTACHMENT = Buffer.from('%PDF-1.4\n% api soak attachment\n'.repeat(40)).toString('base64');

/**
 * A message of the soak corpus: plain UTF-8, Latin-1 with an encoded-word subject, HTML with an
 * attachment, or an invitation, chosen by `kind` (0..99).
 */
export function soakMessage(opts: {
  runId: string;
  n: number;
  to: string;
  kind: number;
  date?: Date;
}): string {
  const { runId, n, to, kind } = opts;
  const date = (opts.date ?? new Date()).toUTCString().replace('GMT', '+0000');
  const mid = `<apisoak-${runId}-${n}@soak.lab>`;
  const head = [
    `From: Soak Sender ${n % 7} <sender${n % 7}@soak.lab>`,
    `To: ${to}`,
    `Date: ${date}`,
    `Message-ID: ${mid}`,
    'MIME-Version: 1.0',
  ];
  if (kind < 50) {
    return [
      ...head,
      `Subject: api soak ${runId} #${n}`,
      'Content-Type: text/plain; charset=utf-8',
      'Content-Transfer-Encoding: 8bit',
      '',
      `Message ${n} of the API soak. Grüße, ça marche.`,
      'x'.repeat(200 + (n % 50) * 20),
      '',
    ].join('\r\n');
  }
  if (kind < 75) {
    return [
      ...head,
      `Subject: =?iso-8859-1?Q?api_soak_r=E9sum=E9_${n}?=`,
      'Content-Type: text/plain; charset=iso-8859-1',
      'Content-Transfer-Encoding: quoted-printable',
      '',
      `R=E9sum=E9 du message ${n}, d=E9j=E0 vu.`,
      '',
    ].join('\r\n');
  }
  if (kind < 97) {
    const b = `b-${runId}-${n}`;
    return [
      ...head,
      `Subject: api soak html ${runId} #${n}`,
      `Content-Type: multipart/mixed; boundary="${b}"`,
      '',
      `--${b}`,
      'Content-Type: text/html; charset=utf-8',
      '',
      `<html><body><p>Message <b>${n}</b></p><img src="https://example.invalid/t.png"></body></html>`,
      `--${b}`,
      `Content-Type: application/pdf; name="doc-${n}.pdf"`,
      'Content-Transfer-Encoding: base64',
      `Content-Disposition: attachment; filename="doc-${n}.pdf"`,
      '',
      ATTACHMENT.replace(/.{76}/g, '$&\r\n'),
      `--${b}--`,
      '',
    ].join('\r\n');
  }
  const start = new Date(Date.now() + 86_400_000).toISOString().replace(/[-:]/g, '').slice(0, 15);
  return [
    ...head,
    `Subject: api soak invitation #${n}`,
    'Content-Type: text/calendar; charset=utf-8; method=REQUEST',
    '',
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//plimail//api-soak//EN',
    'METHOD:REQUEST',
    'BEGIN:VEVENT',
    `UID:apisoak-${runId}-${n}@soak.lab`,
    `DTSTAMP:${start}Z`,
    `DTSTART:${start}Z`,
    `SUMMARY:Soak meeting ${n}`,
    `ORGANIZER:mailto:sender${n % 7}@soak.lab`,
    `ATTENDEE;RSVP=TRUE:mailto:${to}`,
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ].join('\r\n');
}

/** UIDs, \Seen and \Flagged of every selectable folder, as Dovecot has them now. */
export async function serverState(client: ImapFlow): Promise<Map<string, FolderState>> {
  const out = new Map<string, FolderState>();
  for (const box of await client.list()) {
    if (box.flags.has('\\Noselect') || box.flags.has('\\NonExistent')) continue;
    const lock = await client.getMailboxLock(box.path);
    try {
      const f: FolderState = { uids: [], seen: [], flagged: [] };
      if (client.mailbox && client.mailbox.exists > 0) {
        for await (const m of client.fetch('1:*', { uid: true, flags: true })) {
          f.uids.push(m.uid);
          if (m.flags?.has('\\Seen')) f.seen.push(m.uid);
          if (m.flags?.has('\\Flagged')) f.flagged.push(m.uid);
        }
      }
      out.set(box.path, f);
    } finally {
      lock.release();
    }
  }
  return out;
}

export type OtherOp = 'append' | 'append-archive' | 'seen' | 'flag' | 'move' | 'expunge';

/** One action of the other device on an account; returns what it did, or null when there was nothing to do. */
export async function otherClientOp(
  client: ImapFlow,
  op: OtherOp,
  raw: string,
  pick: (n: number) => number,
): Promise<string | null> {
  if (op === 'append') {
    await client.append('INBOX', raw);
    return 'append INBOX';
  }
  if (op === 'append-archive') {
    await client.append('Archive', raw, ['\\Seen']);
    return 'append Archive';
  }
  const lock = await client.getMailboxLock('INBOX');
  try {
    const exists = client.mailbox ? client.mailbox.exists : 0;
    if (exists === 0) return null;
    const seq = String(pick(exists) + 1);
    if (op === 'seen') await client.messageFlagsAdd(seq, ['\\Seen']);
    else if (op === 'flag') await client.messageFlagsAdd(seq, ['\\Flagged']);
    else if (op === 'move') await client.messageMove(seq, 'Archive');
    else await client.messageDelete(seq);
    return `${op} INBOX`;
  } finally {
    lock.release();
  }
}
