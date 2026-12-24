// A new recovery address waits in `recovery_email_changes` (migrations.ts) until a link mailed to it is
// opened (specs/api/auth.md#authupdaterecoveryemail). Until then the old address stays the one that gets
// reset links and sign-in codes. The table sits beside `users`, so a pending address never meets the
// unique index on `lower(users.recovery_email)`, and the old backend ignores it after a rollback.
import { createHash, randomBytes } from 'node:crypto';
import type { Database } from '@plimail/core';
import type { Generated } from 'kysely';
import type { MailLanguage } from '../systemMail/language.ts';
import { pageTexts } from '../systemMail/mails.ts';
import { escapeHtml } from '../systemMail/render.ts';

export const RECOVERY_LINK_MS = 24 * 60 * 60 * 1000;
export const RECOVERY_CONFIRM_PATH = '/recovery-email/confirm';
/** A link token: 32 random bytes in hex. Anything else is refused before it reaches the database. */
export const RECOVERY_TOKEN_RE = /^[0-9a-f]{64}$/;

type RecoveryEmailChangesTable = {
  user_id: string;
  email: string;
  previous_email: string | null;
  token_hash: string;
  expires_at: Date;
  created_at: Generated<Date>;
};

type Tables = { recovery_email_changes: RecoveryEmailChangesTable };

const tables = (db: Database) => db.withTables<Tables>();

export const tokenHash = (token: string) => createHash('sha256').update(token).digest('hex');

export function newRecoveryToken(): string {
  return randomBytes(32).toString('hex');
}

/** Replaces the user's pending change (one per user: a newer request voids the older link). */
export async function storePendingRecoveryEmail(
  db: Database,
  change: { userId: string; email: string; previous: string | null; token: string; expiresAt: Date },
): Promise<void> {
  await tables(db)
    .insertInto('recovery_email_changes')
    .values({
      user_id: change.userId,
      email: change.email,
      previous_email: change.previous,
      token_hash: tokenHash(change.token),
      expires_at: change.expiresAt,
    })
    .onConflict((oc) =>
      oc.column('user_id').doUpdateSet((eb) => ({
        email: eb.ref('excluded.email'),
        previous_email: eb.ref('excluded.previous_email'),
        token_hash: eb.ref('excluded.token_hash'),
        expires_at: eb.ref('excluded.expires_at'),
        created_at: new Date(),
      })),
    )
    .execute();
}

/** Voids the user's pending change, if any (the address changed another way, or the password did). */
export async function dropPendingRecoveryEmail(db: Database, userId: string): Promise<void> {
  await tables(db).deleteFrom('recovery_email_changes').where('user_id', '=', userId).execute();
}

/** The address waiting for confirmation, or null (none, or its link expired). */
export async function pendingRecoveryEmail(db: Database, userId: string, now: Date): Promise<string | null> {
  const row = await tables(db)
    .selectFrom('recovery_email_changes')
    .select('email')
    .where('user_id', '=', userId)
    .where('expires_at', '>', now)
    .executeTakeFirst();
  return row?.email ?? null;
}

/** The unexpired change a link points at, without using it (the confirmation page). */
export async function findRecoveryChange(db: Database, token: string, now: Date) {
  return tables(db)
    .selectFrom('recovery_email_changes')
    .innerJoin('users', 'users.id', 'recovery_email_changes.user_id')
    .select(['recovery_email_changes.email', 'recovery_email_changes.user_id', 'users.username'])
    .where('token_hash', '=', tokenHash(token))
    .where('expires_at', '>', now)
    .executeTakeFirst();
}

/**
 * Uses a link inside the caller's transaction: the row is deleted whatever happens next, so a link
 * works once. Null when the token is unknown or expired.
 */
export async function takeRecoveryChange(trx: Database, token: string, now: Date) {
  const row = await tables(trx)
    .deleteFrom('recovery_email_changes')
    .where('token_hash', '=', tokenHash(token))
    .where('expires_at', '>', now)
    .returning(['user_id', 'email', 'previous_email'])
    .executeTakeFirst();
  return row ?? null;
}

/**
 * A small page of its own (the frontend has no screen for this). No script; the confirm button is a
 * plain form, so it works under the CSP and a mail scanner that only follows links changes nothing.
 */
export function recoveryPage(
  lang: MailLanguage,
  title: string,
  message: string,
  form?: { token: string },
): string {
  const t = pageTexts(lang);
  const button = form
    ? `<form method="post" action="${RECOVERY_CONFIRM_PATH}?token=${escapeHtml(form.token)}"><button type="submit">${escapeHtml(t.confirm.button)}</button></form>`
    : `<p><a href="/">${escapeHtml(t.home)}</a></p>`;
  return `<!doctype html>
<html lang="${lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>${escapeHtml(title)} - Plimail</title>
<style>:root{color-scheme:light dark}body{font-family:system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem;line-height:1.5}button{font:inherit;padding:.5rem 1.2rem;cursor:pointer}</style>
</head>
<body>
<h1>${escapeHtml(title)}</h1>
<p>${escapeHtml(message)}</p>
${button}
</body>
</html>
`;
}
