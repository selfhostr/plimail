// Log hygiene: what may name a person (an address, a CalDAV path holding one) becomes a stable token.
// For log lines only: stored and user-facing texts keep their words.
import { createHash } from 'node:crypto';

const EMAIL = /[^\s<>"'(),;:]+@[^\s<>"'(),;:]+/g;
const URL_IN_TEXT = /\bhttps?:\/\/[^\s<>"']+/gi;

/** Masks anything that looks like an email address. */
export function scrubEmails(text: string): string {
  return text.replace(EMAIL, '[email]');
}

const digest = (value: string) => createHash('sha256').update(value).digest('hex').slice(0, 12);

/**
 * A URL or href for a log line: the host (when there is one) and a short hash of the whole value, so two
 * lines about one event still match, without the path (`/calendars/ann@example.org/...`).
 */
export function redactHref(href: string): string {
  try {
    const url = new URL(href);
    if (url.host) return `${url.protocol}//${url.host}/~${digest(href)}`;
  } catch {
    // A bare path: no host to keep.
  }
  return `~${digest(href)}`;
}

/** A free text for a log line: URLs reduced to host + hash, then any address masked. */
export function scrubLogText(text: string): string {
  return scrubEmails(text.replace(URL_IN_TEXT, (u) => redactHref(u)));
}
