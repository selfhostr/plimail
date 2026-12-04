// What a backend wrote, as the checks of the other backend need it.
import type { Totp } from './api.ts';

export type UserRef = { id: string; username: string; password: string };

export type World = {
  runId: string;
  /** The session cookie the old backend gave the admin (its sessions live in Redis). */
  legacyCookie: string;
  admin: UserRef & { totp: Totp; deviceCookie: string };
  user2: UserRef & { recoveryEmail: string };
  preferences: Record<string, unknown>;
  /** Preferences written in MailFlow's shapes, as the new backend must read them after the G4 data step. */
  convertedPreferences: Record<string, unknown>;
  settings: Record<string, unknown>;
  account: { id: string; email: string; name: string; senderName: string };
  alias: { id: string; name: string; email: string };
  signatures: { id: string; name: string; html: string }[];
  defaultSignatureId: string;
  signatureImage: { id: string; sha256: string };
  rule: { id: string; name: string };
  blocked: { id: string; email: string };
  contact: { id: string; displayName: string; email: string };
  davCard: { uid: string; bookId: string; fn: string };
  calendarAccount: { id: string; name: string };
  event: { id: string; summary: string };
  invite: { email: string; token: string; url: string };
  systemEmail: { fromEmail: string; fromName: string; host: string; port: number; user: string };
  scheduled: { id: string; subject: string; text: string; to: string };
  draft: { uid: number | null; folder: string; subject: string };
  messages: { read: string; starred: string; snoozed: string; unread: string };
  snoozeUntil: string;
};

/** Message-IDs of the messages a run appends to the mailbox. */
export function messageIds(runId: string) {
  const id = (key: string) => `<cutover-${key}.${runId}@lab.test>`;
  return { read: id('read'), starred: id('starred'), snoozed: id('snoozed'), unread: id('unread') };
}

export function seedMessages(runId: string, to: string): string[] {
  const ids = messageIds(runId);
  return Object.entries(ids).map(([key, id], i) =>
    [
      'From: Cutover Sender <sender@lab.test>',
      `To: ${to}`,
      `Subject: [cutover ${runId}] ${key}`,
      `Message-ID: ${id}`,
      `Date: Thu, 0${i + 1} Oct 2026 10:00:00 +0000`,
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=utf-8',
      '',
      `The ${key} message of cutover run ${runId}.`,
      '',
    ].join('\r\n'),
  );
}
