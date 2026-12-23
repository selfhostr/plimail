// The security log narrowed by kind and dates, page by page or as a file (specs/api/admin.md#adminexportauthevents).
// The file is written while the rows are read, a batch at a time, so its size costs no memory; it stops at AUTH_EVENTS_EXPORT_MAX rows.
import { AUTH_EVENTS_EXPORT_MAX, type AuthEventFilter } from '@plimail/contract';
import type { Database, Logger } from '@plimail/core';
import { type ExpressionBuilder, sql } from 'kysely';

const BATCH = 1000;

type Row = Awaited<ReturnType<ReturnType<typeof authEvents>['execute']>>[number];

const isAdminEvent = sql<boolean>`starts_with(event_type, 'admin_')`;

// biome-ignore lint/suspicious/noExplicitAny: the tables of the database, whose type kysely infers at each call
const narrowed = (f: AuthEventFilter) => (eb: ExpressionBuilder<any, any>) =>
  eb.and([
    ...(f.kind === 'failed' ? [eb('success', '=', false)] : []),
    ...(f.kind === 'admin' ? [isAdminEvent] : []),
    ...(f.kind === 'signin' ? [eb.not(isAdminEvent)] : []),
    ...(f.from ? [eb('created_at', '>=', new Date(f.from))] : []),
    ...(f.to ? [eb('created_at', '<', new Date(f.to))] : []),
  ]);

const selected = (db: Database, f: AuthEventFilter) =>
  db
    .selectFrom('auth_events')
    .select(['id', 'event_type', 'username', 'user_id', 'actor_username', 'ip', 'success', 'created_at'])
    .select(
      sql<string | null>`(SELECT d.detail FROM auth_event_details d WHERE d.event_id = auth_events.id)`.as(
        'detail',
      ),
    )
    .where(narrowed(f));

/** The events the filter keeps, most recent first. */
export const authEvents = (db: Database, f: AuthEventFilter) =>
  selected(db, f).orderBy('created_at', 'desc').orderBy('id', 'desc');

export async function countAuthEvents(db: Database, f: AuthEventFilter): Promise<number> {
  const { n } = await db
    .selectFrom('auth_events')
    .select((eb) => eb.fn.countAll<string>().as('n'))
    .where(narrowed(f))
    .executeTakeFirstOrThrow();
  return Number(n);
}

/** By id, which is the order they were written in: it alone tells where a batch stopped, two dates may be equal. */
async function* batches(db: Database, f: AuthEventFilter): AsyncGenerator<Row[]> {
  let last: string | null = null;
  for (let left = AUTH_EVENTS_EXPORT_MAX; left > 0; ) {
    const from: string | null = last;
    const rows: Row[] = await selected(db, f)
      .$if(from !== null, (q) => q.where('id', '<', from as string))
      .orderBy('id', 'desc')
      .limit(Math.min(BATCH, left))
      .execute();
    if (rows.length) yield rows;
    if (rows.length < BATCH) return;
    left -= rows.length;
    last = String((rows.at(-1) as Row).id);
  }
}

/**
 * A cell: always quoted, and with an apostrophe before what a spreadsheet would run as a formula. A username is
 * whatever someone typed on the login page.
 */
export function csvCell(value: string): string {
  const safe = /^[\s]*[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return `"${safe.replaceAll('"', '""')}"`;
}

/** `2026-12-23 08:45:14`: what a spreadsheet reads as a date. In UTC, as the column says. */
const csvDate = (d: Date) => d.toISOString().slice(0, 19).replace('T', ' ');

const COLUMNS = [
  'created_at_utc',
  'event_type',
  'username',
  'actor_username',
  'ip',
  'success',
  'user_id',
  'detail',
] as const;

export async function* authEventsCsv(
  db: Database,
  f: AuthEventFilter,
  separator: ',' | ';',
): AsyncGenerator<string> {
  // The byte order mark is how Excel knows the file is UTF-8.
  yield `\uFEFF${COLUMNS.join(separator)}\r\n`;
  for await (const rows of batches(db, f)) {
    yield rows
      .map((e) => {
        const cells = [
          e.event_type,
          e.username,
          e.actor_username,
          e.ip,
          String(e.success),
          e.user_id,
          e.detail,
        ];
        return `${[csvDate(e.created_at), ...cells.map((v) => csvCell(v ?? ''))].join(separator)}\r\n`;
      })
      .join('');
  }
}

export async function* authEventsJson(db: Database, f: AuthEventFilter): AsyncGenerator<string> {
  yield '[';
  let first = true;
  for await (const rows of batches(db, f)) {
    const text = rows
      .map((e) => JSON.stringify({ ...e, created_at: e.created_at.toISOString() }))
      .join(',\n');
    yield `${first ? '\n' : ',\n'}${text}`;
    first = false;
  }
  yield '\n]\n';
}

/** The text as a response body, read as fast as the client takes it. A failure cuts the download, never ends it well. */
export function streamOf(
  text: AsyncGenerator<string>,
  log: Pick<Logger, 'error'>,
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    async pull(controller) {
      try {
        const { done, value } = await text.next();
        if (done) controller.close();
        else controller.enqueue(encoder.encode(value));
      } catch (err) {
        log.error({ err }, 'security log download failed');
        controller.error(new Error('the log could not be read'));
      }
    },
    async cancel() {
      await text.return(undefined);
    },
  });
}
