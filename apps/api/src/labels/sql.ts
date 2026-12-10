// The SQL that says which labels a message row carries. A label is on a message when the message's synced
// IMAP flags hold the label's keyword, put there by Plimail or by another client and read by the engine's
// sync like any flag. The labels themselves are the user's `users.preferences.mailLabels` (labels/store.ts).
// Aliases: `m` messages, `a` email_accounts.
import { sql } from 'kysely';
import { LABELS_KEY } from './store.ts';

/** The ids of the user's labels on `m`, oldest label first: the `labels` column of a message row. */
export const LABEL_IDS = sql`coalesce((SELECT array_agg(l.v->>'id' ORDER BY l.o)
  FROM users u CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(u.preferences->${LABELS_KEY}::text) = 'array'
    THEN u.preferences->${LABELS_KEY}::text ELSE '[]'::jsonb END) WITH ORDINALITY AS l(v, o)
  WHERE u.id = a.user_id AND m.flags @> jsonb_build_array(l.v->'keyword')), ARRAY[]::text[])`;

/** Row `row` (default `m`) carries this keyword (`null`: a label that does not exist, which no row carries). */
export const hasKeyword = (keyword: string | null, row = 'm') =>
  keyword === null
    ? sql`false`
    : sql`coalesce(${sql.ref(`${row}.flags`)} @> ${JSON.stringify([keyword])}::jsonb, false)`;
