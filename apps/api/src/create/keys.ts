// One creation per `X-Idempotency-Key` of `calendar.createEvent`, `contacts.create` and `addressBooks.createContact`
// (specs/api/calendar.md#create-keys). Table `create_keys` (migration 0111): what the first try got to, so that the next
// one ends it instead of starting again. The UID of the item comes from the key too: a calendar or contact server refuses
// a second one by itself (`If-None-Match: *` on `<uid>.ics`), whatever became of the row.
import { createHmac, randomUUID } from 'node:crypto';
import { CREATE_KEY_HEADER, CreateHeaders, type CreateRefusedBody } from '@plimail/contract';
import type { Database } from '@plimail/core';
import type { Context } from 'hono';
import { sql } from 'kysely';
import type { z } from 'zod';
import type { AppEnv } from '../env.ts';

export type CreateKind = 'event' | 'contact' | 'card';

/** How long one try holds the key without a sign of life: each step it reaches starts it again. */
export const CREATE_LEASE_MS = 5 * 60_000;
/** How long a key is remembered. */
export const CREATE_KEY_DAYS = 30;

/** The key of the request in lower case (Swift writes a UUID in capitals), null without one, or the 400 of a bad one. */
export function createKeyOf(c: Context<AppEnv>): string | null | Response {
  const parsed = CreateHeaders.safeParse({ [CREATE_KEY_HEADER]: c.req.header(CREATE_KEY_HEADER) });
  if (!parsed.success) return c.json({ error: `Invalid ${CREATE_KEY_HEADER}: must be a UUID` }, 400);
  return parsed.data[CREATE_KEY_HEADER]?.toLowerCase() ?? null;
}

const secret = (encryptionKey: string) =>
  createHmac('sha256', encryptionKey).update('plimail create key v1').digest();

/**
 * The UID of what `key` creates for this user. Not the key itself: the same key sent by somebody else, or one copied from
 * the UID of an event, must never point at an item that exists.
 */
export function uidOf(encryptionKey: string, userId: string, key: string): string {
  const b = createHmac('sha256', secret(encryptionKey)).update(`uid\0${userId}\0${key}`).digest();
  b[6] = ((b[6] as number) & 0x0f) | 0x80;
  b[8] = ((b[8] as number) & 0x3f) | 0x80;
  const h = b.toString('hex');
  return [h.slice(0, 8), h.slice(8, 12), h.slice(12, 16), h.slice(16, 20), h.slice(20, 32)].join('-');
}

/** Nothing said (absent, null, empty, false) is one thing; the order of fields and the ends of a text do not count. */
function plain(value: unknown): unknown {
  if (typeof value === 'string') return value.replace(/\r\n?/g, '\n').trim() || undefined;
  if (Array.isArray(value)) {
    const items = value.map((v) => plain(v) ?? null);
    return items.length ? items : undefined;
  }
  if (value && typeof value === 'object') {
    const fields = Object.entries(value)
      .map(([k, v]) => [k, plain(v)] as const)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : 1));
    return fields.length ? Object.fromEntries(fields) : undefined;
  }
  return value === false || value === null ? undefined : value;
}

/** What a creation says, as a hash under a key of the instance: never the text (as `send_idempotency.content`). */
export const contentOf = (encryptionKey: string, content: unknown): string =>
  createHmac('sha256', secret(encryptionKey))
    .update(`content\0${JSON.stringify(plain(content)) ?? ''}`)
    .digest('base64url');

/**
 * `claimed`: nothing left for the server yet. `sent`: it may have the item. `stored`: it has it, the guests are not told.
 * `mailing`: their invitation is on its way. `done`. `gone`: made, then deleted.
 */
type State = 'claimed' | 'sent' | 'stored' | 'mailing' | 'done' | 'gone';

type KeyRow = {
  kind: CreateKind;
  state: State;
  uid: string;
  /** The calendar or address book of the first try. */
  place: string | null;
  /** What the item says; '' when that is not known. */
  content: string;
  item_id: string | null;
  answer: Record<string, unknown> | null;
};

export type CreateRequest = {
  userId: string;
  key: string;
  kind: CreateKind;
  uid: string;
  place: string | null;
  content: string;
};

/** The item of this key, being made by another request, or taken over by one. */
export class CreateBusyError extends Error {
  override name = 'CreateBusyError';
}

const lease = sql`now() + make_interval(secs => ${CREATE_LEASE_MS / 1000})`;

export async function readKey(db: Database, userId: string, key: string): Promise<KeyRow | null> {
  const { rows } = await sql<KeyRow>`
    SELECT kind, state, uid, place, content, item_id, answer FROM create_keys
     WHERE user_id = ${userId}::uuid AND key = ${key}::uuid`.execute(db);
  return rows[0] ?? null;
}

/** The user's old keys go with each new one: rows stay bounded by what a user creates in a month. */
export async function pruneKeys(db: Database, userId: string): Promise<void> {
  await sql`
    DELETE FROM create_keys
     WHERE user_id = ${userId}::uuid AND created_at < now() - make_interval(days => ${CREATE_KEY_DAYS})`.execute(
    db,
  );
}

/**
 * The key for this request alone, and what the try before it got to; null when that one ended, or still runs. One
 * statement: of two requests at the same time, in two processes too, one gets it.
 */
async function claim(db: Database, r: CreateRequest, token: string): Promise<KeyRow | null> {
  const { rows } = await sql<KeyRow>`
    INSERT INTO create_keys (user_id, key, kind, state, uid, place, content, claim, claimed_until)
    VALUES (${r.userId}::uuid, ${r.key}::uuid, ${r.kind}, 'claimed', ${r.uid}, ${r.place}::uuid, ${r.content},
            ${token}::uuid, ${lease})
    ON CONFLICT (user_id, key) DO UPDATE SET claim = EXCLUDED.claim, claimed_until = EXCLUDED.claimed_until
     WHERE create_keys.kind = EXCLUDED.kind AND create_keys.state NOT IN ('done', 'gone')
       AND create_keys.claimed_until <= now()
    RETURNING kind, state, uid, place, content, item_id, answer`.execute(db);
  return rows[0] ?? null;
}

export type CreateOutcome =
  | { made: true; id: string; answer: Record<string, unknown> }
  | { made: false; code: 'busy' | 'create_gone' }
  /** Made by this key with another content, and left as it is. `id` null: it is an item of another kind. */
  | { made: false; code: 'create_changed'; id: string | null };

export type CreateSteps = {
  /** The item in the database: by its row, else by its UID (a sync or a move gives it another row). */
  find(uid: string, id: string | null): Promise<string | null>;
  /** The item on the server of `place`, brought into the database. */
  look(uid: string, place: string | null): Promise<string | null>;
  /** Everything that can fail before the write leaves. */
  prepare?(): Promise<void>;
  /** The write and its local copy. */
  create(uid: string): Promise<string>;
  /** The server has an item at this address already. */
  taken(err: unknown): boolean;
  /** The server said no: nothing was stored. */
  refused(err: unknown): boolean;
  /** What is left once the item exists (its guests); `mailing` is called just before the first mail. */
  finish?(id: string, now: boolean, mailing: () => Promise<void>): Promise<Record<string, unknown>>;
  /** What a try that stopped while mailing leaves to say. */
  unsure?: Record<string, unknown>;
};

/** Creates the item of a key, or ends what an earlier try began. An error of the steps is thrown on, the key kept or freed. */
export async function createOnce(db: Database, r: CreateRequest, steps: CreateSteps): Promise<CreateOutcome> {
  await pruneKeys(db, r.userId);
  const token = randomUUID();
  const row = await claim(db, r, token);
  if (!row) return replay(db, r, steps);

  const mine = sql`user_id = ${r.userId}::uuid AND key = ${r.key}::uuid AND claim = ${token}::uuid`;
  let place = row.place;
  /** Writes what is reached; a try that lost its lease to another one stops here. */
  const reach = async (state: State, set: { id?: string; content?: string; answer?: unknown } = {}) => {
    const { rows } = await sql`
      UPDATE create_keys
         SET state = ${state}, claimed_until = ${lease}, place = ${place}::uuid,
             item_id = COALESCE(${set.id ?? null}::uuid, item_id), content = COALESCE(${set.content ?? null}, content),
             answer = COALESCE(${set.answer ? JSON.stringify(set.answer) : null}::jsonb, answer)
       WHERE ${mine}
      RETURNING key`.execute(db);
    if (!rows.length) throw new CreateBusyError('This item is being created');
  };

  const before = row.state;
  let free = before === 'claimed';
  try {
    let content = row.content;
    let id: string | null = null;
    let now = false;
    if (before === 'sent') {
      id = (await steps.find(row.uid, null)) ?? (await steps.look(row.uid, row.place));
    } else if (before !== 'claimed') {
      id = (await steps.find(row.uid, row.item_id)) ?? (await steps.look(row.uid, row.place));
      if (!id) {
        await reach('gone');
        return { made: false, code: 'create_gone' };
      }
    }
    if (!id) {
      await steps.prepare?.();
      place = r.place;
      await reach('sent', { content: r.content });
      free = false;
      try {
        id = await steps.create(row.uid);
        content = r.content;
        now = true;
      } catch (err) {
        if (!steps.taken(err)) {
          // After a try without an answer, a refusal says nothing of what that one left.
          free = before === 'claimed' && steps.refused(err);
          throw err;
        }
        id = (await steps.find(row.uid, null)) ?? (await steps.look(row.uid, r.place));
        if (!id) throw err;
        // Made by this key before it was forgotten: what it says is not known, nor whether its guests were told.
        if (before === 'claimed') {
          await reach('done', { id, content: '', answer: {} });
          return { made: false, code: 'create_changed', id };
        }
      }
    }
    let answer: Record<string, unknown>;
    if (before === 'mailing') answer = steps.unsure ?? {};
    else {
      const item = id;
      await reach('stored', { id: item, content });
      answer = (await steps.finish?.(item, now, () => reach('mailing'))) ?? {};
    }
    await reach('done', { id, answer });
    return content === r.content ? { made: true, id, answer } : { made: false, code: 'create_changed', id };
  } catch (err) {
    // The next try need not wait for the lease; nothing is kept of one that surely made nothing.
    await (free
      ? sql`DELETE FROM create_keys WHERE ${mine}`
      : sql`UPDATE create_keys SET claimed_until = now() WHERE ${mine}`
    )
      .execute(db)
      .catch(() => {});
    if (err instanceof CreateBusyError) return { made: false, code: 'busy' };
    throw err;
  }
}

/** The answer of a key whose item was made. */
async function replay(db: Database, r: CreateRequest, steps: CreateSteps): Promise<CreateOutcome> {
  const row = await readKey(db, r.userId, r.key);
  if (row && row.kind !== r.kind) return { made: false, code: 'create_changed', id: null };
  if (row?.state === 'gone') return { made: false, code: 'create_gone' };
  if (row?.state !== 'done') return { made: false, code: 'busy' };
  try {
    // Asked to the server too: a sync that finds it under another name drops the row before it adds the new one.
    const id = (await steps.find(row.uid, row.item_id)) ?? (await steps.look(row.uid, row.place));
    if (!id) return { made: false, code: 'create_gone' };
    if (row.content !== r.content) return { made: false, code: 'create_changed', id };
    return { made: true, id, answer: row.answer ?? {} };
  } catch (err) {
    if (err instanceof CreateBusyError) return { made: false, code: 'busy' };
    throw err;
  }
}

/** Whether a DAV server answered a write with a refusal: nothing was stored. A 408 or a 5xx says nothing of it. */
export const saidNo = (status: number | undefined): boolean =>
  status !== undefined && status >= 400 && status < 500 && status !== 408;

/** The user deleted the item before the app heard of its creation: the key does not make it again. */
export async function forgetCreated(db: Database, userId: string, uid: string | null): Promise<void> {
  if (!uid) return;
  await sql`
    UPDATE create_keys SET state = 'gone'
     WHERE user_id = ${userId}::uuid AND uid = ${uid} AND state = 'sent'`.execute(db);
}

const REFUSALS = {
  busy: 'This is already being created. Try again in a moment.',
  create_gone: 'This was created, then deleted.',
  create_changed: 'This was already created, without your latest changes.',
} as const;

/** The 409 body of an outcome that is not `made`. */
export function createRefusal(o: Exclude<CreateOutcome, { made: true }>): z.output<typeof CreateRefusedBody> {
  return {
    error: REFUSALS[o.code],
    code: o.code,
    ...(o.code === 'create_changed' && o.id ? { id: o.id } : {}),
  };
}
