// `mailto:` links (RFC 6068) open Écrire with what they carry: addresses, `cc`, `bcc`, `subject`, `body`.
// Other header fields (`in-reply-to`, `from`…) are ignored, as the RFC allows for unsafe ones.
import { addRecipients, parseRecipients, type Recipient } from './draft.ts';
import { useCompose } from './store.ts';

export type MailtoFields = {
  to: Recipient[];
  cc: Recipient[];
  bcc: Recipient[];
  subject: string;
  body: string;
};

function decode(value: string): string {
  try {
    return decodeURIComponent(value.replace(/\+/g, '%20'));
  } catch {
    return value;
  }
}

/** Null when `href` is not a `mailto:` link. */
export function parseMailto(href: string): MailtoFields | null {
  const m = /^mailto:([^?#]*)(?:\?([^#]*))?/i.exec(href.trim());
  if (!m) return null;
  const fields: MailtoFields = { to: [], cc: [], bcc: [], subject: '', body: '' };
  // `+` is a literal in the address part (a+tag@host), a space only in the query.
  const path = (() => {
    try {
      return decodeURIComponent(m[1] ?? '');
    } catch {
      return m[1] ?? '';
    }
  })();
  fields.to = parseRecipients(path).recipients;
  for (const pair of (m[2] ?? '').split('&')) {
    if (!pair) continue;
    const eq = pair.indexOf('=');
    const key = decode(eq < 0 ? pair : pair.slice(0, eq)).toLowerCase();
    const value = eq < 0 ? '' : decode(pair.slice(eq + 1));
    if (key === 'to' || key === 'cc' || key === 'bcc') {
      fields[key] = addRecipients(fields[key], parseRecipients(value).recipients);
    } else if (key === 'subject' && !fields.subject) {
      fields.subject = value.replace(/[\r\n]+/g, ' ');
    } else if (key === 'body' && !fields.body) {
      fields.body = value.replace(/\r\n/g, '\n');
    }
  }
  return fields;
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

/** The editor's HTML for a plain-text body: one paragraph per line, escaped. */
export function textToParagraphs(text: string): string {
  if (!text) return '';
  return text
    .split('\n')
    .map((line) => (line ? `<p>${escapeHtml(line)}</p>` : '<p></p>'))
    .join('');
}

/** Opens Écrire on a `mailto:` link; false when `href` is not one. */
export function openMailto(href: string): boolean {
  const fields = parseMailto(href);
  if (!fields) return false;
  useCompose.getState().openCompose({
    mode: 'new',
    prefill: {
      to: fields.to,
      cc: fields.cc,
      bcc: fields.bcc,
      subject: fields.subject,
      html: textToParagraphs(fields.body),
      text: fields.body,
    },
  });
  return true;
}
