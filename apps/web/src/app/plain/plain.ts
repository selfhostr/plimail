// The English a server answers with, said in the app's own words. The server's messages stay as they are (the phone
// apps read them): this is the one place the web turns the ones it knows into its own language, and the one general
// sentence for the others, so that no window of the app shows a line of English it did not write.
import { ApiError } from '@plimail/client';
import { plain } from './strings.ts';

type Reader = (match: RegExpExecArray) => string;

/** In the order they are tried: the first that matches says it. */
const KNOWN: readonly [RegExp, Reader][] = [
  [/^Incorrect password\b/i, () => plain.wrongPassword],
  [/^Password must be at least (\d+) characters/i, (m) => plain.passwordShort(m[1] ?? '')],
  [/^Password must be at most (\d+) bytes/i, (m) => plain.passwordLong(m[1] ?? '')],
  [/^Username already taken/i, () => plain.usernameTaken],
  [/^Username( and password)? required/i, () => plain.usernameNeeded],
  [/^Valid email address required/i, () => plain.emailInvalid],
  [/^User not found/i, () => plain.userGone],
  [/^Not authenticated/i, () => plain.signedOut],
  [/^(This code is not the right one|Invalid code)/i, () => plain.wrongCode],
  [/^Too many accounts/i, () => plain.tooManyAccounts],
  [/^Too many\b/i, () => plain.tooMany],
  [
    /self[- ]signed|unable to verify the (first )?certificate|certificate has expired|altnames|CERT_[A-Z_]+/i,
    () => plain.certificate,
  ],
  [/ENOTFOUND|getaddrinfo|EAI_AGAIN/i, () => plain.hostNotFound],
  [/ECONNREFUSED|connection refused/i, () => plain.refused],
  [/ETIMEDOUT|timed out|EHOSTUNREACH|ENETUNREACH|ECONNRESET/i, () => plain.silent],
  [/STARTTLS/i, () => plain.noTls],
  [
    /Invalid login|Authentication failed|authentication failed|Invalid credentials|\b535\b/,
    () => plain.login,
  ],
  [/^The address must be https/i, () => plain.addressNotAllowed],
  [/Host resolves to a private|cannot be a local address/i, () => plain.privateHost],
  [/^JMAP: no session found/i, () => plain.jmapNoSession],
  [/^JMAP: this address leads to another server, (\S+?)\. Type/i, (m) => plain.jmapOtherServer(m[1] ?? '')],
  [/^JMAP: the server offers no mail account/i, () => plain.jmapNoMail],
  [/^JMAP: the mail server found for this address/i, () => plain.jmapAddress],
  [/^JMAP: authentication failed/i, () => plain.login],
  // Why an event of an .ics file was not imported.
  [/^Event too large/, () => plain.eventTooLarge],
  [/^Unreadable start/, () => plain.eventNoStart],
  [/^Unreadable event/, () => plain.eventUnreadable],
  [/^Recurrence rule too costly/, () => plain.eventRule],
  [/^Refused by the CalDAV server/, () => plain.calendarRefused],
  [/^The CalDAV server could not be reached/, () => plain.calendarSilent],
  [/^Calendar writes are turned off/, () => plain.calendarReadOnly],
  [/^Not attempted: the server refused/, () => plain.eventNotTried],
];

/** What a server said, in the app's words; null when it is not one of the messages known. */
export function plainMessage(message: string | null | undefined): string | null {
  if (!message) return null;
  for (const [pattern, say] of KNOWN) {
    const found = pattern.exec(message);
    if (found) return say(found);
  }
  return null;
}

/** The text of an error from a server: the known message in the app's words, else `fallback`, never the English. */
export function plainError(err: unknown, fallback: string = plain.unknown): string {
  if (!(err instanceof ApiError)) return fallback;
  if (err.code === 'wrong_password') return plain.wrongPassword;
  if (err.status === 429) return plain.tooMany;
  return plainMessage(err.message) ?? fallback;
}
