// What the calendar and contacts routes reach outside the database, injected so tests never touch the
// network: the CalDAV fetch, the invitation mailer, the IMAP part reader, the fetch for Gravatar.
import type { CaldavTransport, InviteMailer, InvitePartReader } from '@plimail/calendar';
import type { KeyInput } from '@plimail/core';

export type CalendarServices = {
  /** `ENCRYPTION_KEY`, or its keyring during a rotation: CalDAV passwords are stored under it. */
  encryptionKey: KeyInput;
  /** Pinned-IP fetch and host validation for CalDAV servers. */
  transport: CaldavTransport;
  /** Mails iTIP messages through the user's own SMTP account (packages/smtp). */
  mailer: InviteMailer;
  /** Reads `text/calendar` parts of mail (MailEngine). */
  parts: InvitePartReader;
  /** Fetch for public sites (Gravatar): never to a private address, never in tests. */
  fetchPublic(url: string, init?: RequestInit): Promise<Response>;
  /** The admin policy `allowPrivateHosts` (system settings), read when a server URL is checked. */
  allowPrivateHosts(): Promise<boolean>;
  /**
   * The CalDAV server an address publishes (autoconfig, SRV, .well-known), looked up server-side. Lets a mail
   * account's password go to that host. Read-only, so `CALDAV_READ_ONLY` does not affect it.
   */
  caldavUrlFor?(email: string, opts: { allowPrivate: boolean }): Promise<string | null>;
};
