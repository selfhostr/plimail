// Labels (specs/api/labels.md): the user's own list, kept in `users.preferences.mailLabels` (no table of
// its own), and the IMAP keyword that carries each label on the messages.
import { randomBytes, randomUUID } from 'node:crypto';
import { MAX_MAIL_LABELS } from '@plimail/contract';
import type { Database } from '@plimail/core';
import { sql } from 'kysely';

export type LabelRow = { id: string; name: string; color: string; keyword: string; created_at: string };

/** Where the labels live in `users.preferences`. PATCH /api/auth/preferences cannot write it. */
export const LABELS_KEY = 'mailLabels';

/** Colours a new label cycles through when the user did not pick one. */
export const LABEL_PALETTE = [
  '#ef4444',
  '#f97316',
  '#eab308',
  '#22c55e',
  '#14b8a6',
  '#3b82f6',
  '#8b5cf6',
  '#ec4899',
] as const;

/** A fresh IMAP keyword: an atom every server accepts, lowercase so a server that folds case matches it. */
export const newKeyword = (): string => `$plimail_${randomBytes(6).toString('hex')}`;

/** Case and accents ignored: how two names are compared, and how `label:` finds one. */
export const foldName = (s: string): string =>
  s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();

const KEYWORD_RE = /^\$plimail_[0-9a-f]{12}$/;
const COLOR_RE = /^#[0-9a-f]{6}$/;

/** The stored entries that are well formed; anything else (a hand edit, a bad restore) is left out. */
function parse(value: unknown): LabelRow[] {
  if (!Array.isArray(value)) return [];
  const out: LabelRow[] = [];
  const ids = new Set<string>();
  for (const v of value) {
    const l = v as Partial<LabelRow> | null;
    if (
      l &&
      typeof l.id === 'string' &&
      !ids.has(l.id) &&
      typeof l.name === 'string' &&
      typeof l.color === 'string' &&
      COLOR_RE.test(l.color) &&
      typeof l.keyword === 'string' &&
      KEYWORD_RE.test(l.keyword) &&
      typeof l.created_at === 'string'
    ) {
      ids.add(l.id);
      out.push({ id: l.id, name: l.name, color: l.color, keyword: l.keyword, created_at: l.created_at });
    }
  }
  return out;
}

export async function listLabels(db: Database, userId: string): Promise<LabelRow[]> {
  const { rows } = await sql<{ labels: unknown }>`
    SELECT preferences->${LABELS_KEY}::text AS labels FROM users WHERE id = ${userId}::uuid`.execute(db);
  return parse(rows[0]?.labels);
}

/**
 * Reads the list under the user row's lock, lets `change` decide, writes the list back when it returned
 * one. Two tabs creating at once cannot both pass the name check.
 */
async function mutate<T>(
  db: Database,
  userId: string,
  change: (labels: LabelRow[]) => { next?: LabelRow[]; out: T },
): Promise<T> {
  return db.transaction().execute(async (trx) => {
    const { rows } = await sql<{ labels: unknown }>`
      SELECT preferences->${LABELS_KEY}::text AS labels FROM users WHERE id = ${userId}::uuid FOR UPDATE`.execute(
      trx,
    );
    const { next, out } = change(parse(rows[0]?.labels));
    if (next) {
      await sql`UPDATE users SET preferences = jsonb_set(COALESCE(preferences, '{}'::jsonb),
        ${`{${LABELS_KEY}}`}::text[], ${JSON.stringify(next)}::jsonb) WHERE id = ${userId}::uuid`.execute(
        trx,
      );
    }
    return out;
  });
}

const taken = (labels: LabelRow[], name: string, except?: string) =>
  labels.some((l) => l.id !== except && foldName(l.name) === foldName(name));

export type CreateOutcome = { label: LabelRow } | { error: 'limit' | 'exists' };

export function createLabel(
  db: Database,
  userId: string,
  name: string,
  color: string | undefined,
): Promise<CreateOutcome> {
  return mutate<CreateOutcome>(db, userId, (labels) => {
    if (labels.length >= MAX_MAIL_LABELS) return { out: { error: 'limit' } };
    if (taken(labels, name)) return { out: { error: 'exists' } };
    const used = new Set(labels.map((l) => l.keyword));
    let keyword = newKeyword();
    while (used.has(keyword)) keyword = newKeyword();
    const label: LabelRow = {
      id: randomUUID(),
      name,
      color: color ?? LABEL_PALETTE[labels.length % LABEL_PALETTE.length] ?? '#3b82f6',
      keyword,
      created_at: new Date().toISOString(),
    };
    return { next: [...labels, label], out: { label } };
  });
}

export type UpdateOutcome = { label: LabelRow } | { error: 'not_found' | 'exists' };

export function updateLabel(
  db: Database,
  userId: string,
  id: string,
  patch: { name?: string; color?: string },
): Promise<UpdateOutcome> {
  return mutate<UpdateOutcome>(db, userId, (labels) => {
    const current = labels.find((l) => l.id === id);
    if (!current) return { out: { error: 'not_found' } };
    if (patch.name !== undefined && taken(labels, patch.name, id)) return { out: { error: 'exists' } };
    const label = {
      ...current,
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      ...(patch.color ? { color: patch.color } : {}),
    };
    return { next: labels.map((l) => (l.id === id ? label : l)), out: { label } };
  });
}

/**
 * Removes the label. Its keyword stays on the server's messages: nothing names it any more, and stripping it
 * would be a STORE on every message that ever carried it. A later label never reuses it (keywords are random).
 */
export function deleteLabel(db: Database, userId: string, id: string): Promise<boolean> {
  return mutate(db, userId, (labels) =>
    labels.some((l) => l.id === id) ? { next: labels.filter((l) => l.id !== id), out: true } : { out: false },
  );
}

/** The ids of the labels whose keyword is among a row's synced flags, oldest label first. */
export function labelIdsOf(labels: readonly LabelRow[], flags: readonly string[]): string[] {
  const set = new Set(flags);
  return labels.filter((l) => set.has(l.keyword)).map((l) => l.id);
}
