// The input of a read action: the plain text of a message of the session user and of the earlier messages
// of its thread, never HTML (INV-24: the message is looked up through the user's accounts first). A body
// that is only stored as HTML is turned into text here; a body not fetched yet is fetched as when the
// message is opened. The whole is capped so a long thread cannot make a huge (and costly) request.
import type { Database, Logger } from '@plimail/core';
import { withoutInlineMarker } from '@plimail/mime';
import { sql } from 'kysely';
import { attachmentsOf, type BodyRow, bodyRow, fetchBodyInto, hasStoredBody } from '../mail/body.ts';
import type { MailOps } from '../mail/engine.ts';
import { LOOSE_UUID } from '../mail/store.ts';

/** Characters of mail sent to a provider at most, the whole thread included. */
export const AI_MAX_MAIL_CHARS = 50_000;
/** Characters of one earlier message of the thread at most. */
export const AI_MAX_EARLIER_CHARS = 10_000;
/** Earlier messages of the thread looked at. */
export const AI_THREAD_DEPTH = 10;
/** Attachments of the open mail named to the model, at most. */
const AI_MAX_ATTACHMENT_NAMES = 20;
const BODY_FETCH_MS = 20_000;

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

/** Plain text of an HTML body: blocks become lines, tags go, entities are decoded. */
export function htmlToText(html: string): string {
  return html
    .replace(/<(head|style|script|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6]|blockquote|table|section|article)\s*>/gi, '\n')
    .replace(/<li\b[^>]*>/gi, '- ')
    .replace(/<[^>]+>/g, '')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
      if (e[0] === '#') {
        const code = e[1]?.toLowerCase() === 'x' ? Number.parseInt(e.slice(2), 16) : Number(e.slice(1));
        return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m;
      }
      return ENTITIES[e.toLowerCase()] ?? m;
    })
    .replace(/[ \t]+/g, (run, at: number, all: string) => (all[at + run.length] === '\n' ? '' : run))
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const textOf = (r: { body_text: string | null; body_html: string | null }) =>
  r.body_text?.trim() ? r.body_text.trim() : r.body_html ? htmlToText(withoutInlineMarker(r.body_html)) : '';

function cap(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max)}\n[...]`;
}

type Header = {
  from_name: string | null;
  from_email: string | null;
  date: Date | string | null;
  subject: string | null;
};

function block(h: Header, text: string): string {
  const from = h.from_name ? `${h.from_name} <${h.from_email ?? ''}>` : (h.from_email ?? '');
  const date = h.date ? new Date(h.date).toISOString() : '';
  return `From: ${from}\nDate: ${date}\nSubject: ${h.subject ?? ''}\n\n${text}`;
}

/** The user's message with its body (fetched when not stored yet); undefined when it is not theirs. */
async function loadRow(
  db: Database,
  ops: MailOps,
  log: Logger,
  userId: string,
  messageId: string,
): Promise<BodyRow | undefined> {
  if (!LOOSE_UUID.test(messageId)) return undefined;
  let row: BodyRow | undefined = await bodyRow(db, userId, messageId);
  if (!row) return undefined;
  if (!hasStoredBody(row) && !row.is_draft) {
    try {
      row = await fetchBodyInto(db, ops, row, BODY_FETCH_MS);
    } catch (err) {
      // The headers still say something; the reason is logged, never the content.
      log.warn({ err, messageId }, 'ai: body not fetched, the request goes without it');
    }
  }
  return row;
}

/**
 * The plain text of one message of the user, cut to `max` characters (`read_mail` of the assistant's
 * tools); undefined when the message is not one of the user's.
 */
export async function messageText(
  db: Database,
  ops: MailOps,
  log: Logger,
  userId: string,
  messageId: string,
  max: number,
): Promise<string | undefined> {
  const row = await loadRow(db, ops, log, userId, messageId);
  if (!row) return undefined;
  return cap(textOf(row), max);
}

/**
 * The thread as text, oldest first, the message itself last; undefined when the message is not one of the
 * user's (the route answers 404 and nothing is sent).
 */
export async function threadText(
  db: Database,
  ops: MailOps,
  log: Logger,
  userId: string,
  messageId: string,
): Promise<string | undefined> {
  const row = await loadRow(db, ops, log, userId, messageId);
  if (!row) return undefined;
  const own = cap(textOf(row), AI_MAX_MAIL_CHARS);
  let budget = AI_MAX_MAIL_CHARS - own.length;

  const { rows } = await sql<Header & { body_text: string | null; body_html: string | null }>`
    SELECT DISTINCT ON (coalesce(m.message_id, m.id::text))
           m.from_name, m.from_email, m.date, m.subject, m.body_text, m.body_html
    FROM messages m
    JOIN messages self ON self.id = ${row.id}
    WHERE m.account_id = self.account_id AND m.thread_key = self.thread_key AND m.id <> self.id
      AND coalesce(m.message_id, '') <> coalesce(self.message_id, '-')
      AND coalesce(m.is_deleted, false) = false
      AND (self.date IS NULL OR m.date IS NULL OR m.date <= self.date)
    ORDER BY coalesce(m.message_id, m.id::text), m.date DESC NULLS LAST
  `.execute(db);
  const earlier = rows
    .sort((a, b) => new Date(b.date ?? 0).getTime() - new Date(a.date ?? 0).getTime())
    .slice(0, AI_THREAD_DEPTH);
  const kept: string[] = [];
  for (const m of earlier) {
    if (budget <= 0) break;
    const text = cap(textOf(m), Math.min(AI_MAX_EARLIER_CHARS, budget));
    if (!text) continue;
    kept.unshift(block(m, text));
    budget -= text.length;
  }
  const files = attachmentsOf(row.attachments)
    .map((a) => a.filename.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .slice(0, AI_MAX_ATTACHMENT_NAMES);
  const last = files.length ? `Attachments: ${files.join(', ')}\n${block(row, own)}` : block(row, own);
  return [...kept, last].join('\n\n----\n\n');
}
