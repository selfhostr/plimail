// The input of a read action: the plain text of a message of the session user and of the earlier messages
// of its thread, never HTML (INV-24: the message is looked up through the user's accounts first). A body
// stored as HTML is turned into the text it shows; a body not fetched yet is fetched as when the message is
// opened. The whole is capped so a long thread cannot make a huge (and costly) request.
import { setImmediate as nextTurn } from 'node:timers/promises';
import type { Database, Logger } from '@plimail/core';
import { visibleText } from '@plimail/imap';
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

/** Characters of a stored body read to find the text of an earlier message. */
const EARLIER_HTML_CHARS = 500_000;
/** Said in place of a text: an answer must not be made up from the part of the mail the reader never sees. */
const NO_TEXT = '(This mail shows no text: it may only hold images.)';

/**
 * The text of a message as its reader sees it: that of the HTML when there is one, the parts it hides left out. The
 * plain text part of such a mail is not shown to them, and may say something else.
 */
function textOf(r: { body_text: string | null; body_html: string | null }, max: number): string {
  if (!r.body_html?.trim()) return cap(r.body_text?.trim() ?? '', max);
  return cap(visibleText(withoutInlineMarker(r.body_html), max), max) || NO_TEXT;
}

function cap(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max)}\n[...]`;
}

type Header = {
  from_name: string | null;
  from_email: string | null;
  date: Date | string | null;
  subject: string | null;
};

/** Between two mails of a thread. */
const BETWEEN = '----';
/** A line of a mail that reads like it would make what follows a mail of its own, from whoever it says. */
// Every line end `^` stops at is left out of the spaces: a run of one would be read again from each of them.
export const apart = (text: string) =>
  text.replace(/^[^\S\r\n\u2028\u2029]*-{4,}[^\S\r\n\u2028\u2029]*$/gm, '- - -');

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
  return textOf(row, max);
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
  const own = apart(textOf(row, AI_MAX_MAIL_CHARS));
  let budget = AI_MAX_MAIL_CHARS - own.length;

  // The bodies of these few only, and no more of each than is used: a thread may hold hundreds of large mails.
  const { rows: earlier } = await sql<Header & { body_text: string | null; body_html: string | null }>`
    WITH others AS (
      SELECT DISTINCT ON (coalesce(m.message_id, m.id::text)) m.id, m.date
      FROM messages m
      JOIN messages self ON self.id = ${row.id}
      WHERE m.account_id = self.account_id AND m.thread_key = self.thread_key AND m.id <> self.id
        AND coalesce(m.message_id, '') <> coalesce(self.message_id, '-')
        AND coalesce(m.is_deleted, false) = false
        AND (self.date IS NULL OR m.date IS NULL OR m.date <= self.date)
      ORDER BY coalesce(m.message_id, m.id::text), m.date DESC NULLS LAST
    ), latest AS (
      SELECT id FROM others ORDER BY date DESC NULLS LAST, id LIMIT ${AI_THREAD_DEPTH}
    )
    SELECT m.from_name, m.from_email, m.date, m.subject,
      left(m.body_text, ${AI_MAX_EARLIER_CHARS * 2}) AS body_text,
      left(m.body_html, ${EARLIER_HTML_CHARS}) AS body_html
    FROM latest JOIN messages m ON m.id = latest.id
    ORDER BY m.date DESC NULLS LAST, m.id
  `.execute(db);
  const kept: string[] = [];
  for (const m of earlier) {
    if (budget <= 0) break;
    // Each is read in a turn of its own: ten mails made to be slow do not add up to one long stop of the server.
    await nextTurn();
    const text = apart(textOf(m, Math.min(AI_MAX_EARLIER_CHARS, budget)));
    if (!text) continue;
    kept.unshift(block(m, text));
    budget -= text.length;
  }
  const files = attachmentsOf(row.attachments)
    .map((a) => a.filename.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .slice(0, AI_MAX_ATTACHMENT_NAMES);
  const last = files.length ? `Attachments: ${files.join(', ')}\n${block(row, own)}` : block(row, own);
  return [...kept, last].join(`\n\n${BETWEEN}\n\n`);
}
