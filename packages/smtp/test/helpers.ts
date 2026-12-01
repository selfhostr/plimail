import { randomUUID } from 'node:crypto';
import { lab } from '@plimail/lab';
import type SMTPTransport from 'nodemailer/lib/smtp-transport/index.js';

// The lab is shared with other agents and test runs: never clear Mailpit, find our own messages by a
// unique subject instead, and keep chaos on for as short as possible.

export const smtpOptions: SMTPTransport.Options = {
  port: lab.smtp.port,
  secure: false,
  ignoreTLS: true,
  auth: { user: 'lab', pass: 'lab' },
};

export const uniqueSubject = (label: string) => `smtp-lab ${label} ${randomUUID()}`;

type Found = { ID: string; Subject: string; To: Array<{ Address: string }>; Bcc: Array<{ Address: string }> };

export async function bySubject(subject: string): Promise<Found[]> {
  const q = encodeURIComponent(`subject:"${subject}"`);
  const res = await fetch(`${lab.mailpitApi}/api/v1/search?query=${q}`);
  if (!res.ok) throw new Error(`mailpit search: ${res.status}`);
  return ((await res.json()) as { messages: Found[] }).messages;
}

export async function rawOf(id: string): Promise<string> {
  const res = await fetch(`${lab.mailpitApi}/api/v1/message/${id}/raw`);
  return res.text();
}
