// What a user is told when the ways into their account change (specs/api/auth.md#security-notices), and what goes on
// acting for them whatever they change (`auth.stillActing`): a forward, a public link, a Reply-To or an assistant server
// added by someone who was in the account outlives a new password. Shown and never removed: they may well be theirs.
import type { Database } from '@plimail/core';
import { smtpDisabled } from '@plimail/smtp';
import { sql } from 'kysely';
import { background } from '../background.ts';
import { NotificationStore } from '../notifications/store.ts';
import type { Ctx } from '../routes/helpers.ts';
import { clientIp } from './http.ts';

export type StillActing = {
  kind: 'forward' | 'public_link' | 'reply_to' | 'assistant';
  /** The rule, the calendar or the alias. */
  name: string;
  /** Where it goes: an address, a server. */
  target: string | null;
};

/** The enabled forwards of the rules, the public calendar links, the Reply-To of the aliases, one's own assistant server. */
export async function stillActing(db: Database, userId: string): Promise<StillActing[]> {
  const { rows } = await sql<StillActing>`
    SELECT 'forward' AS kind, r.name, a->>'value' AS target
      FROM inbox_rules r, jsonb_array_elements(CASE jsonb_typeof(r.actions) WHEN 'array' THEN r.actions ELSE '[]' END) a
      WHERE r.user_id = ${userId}::uuid AND r.enabled AND a->>'type' = 'forward'
    UNION ALL
    SELECT 'public_link', c.name, NULL
      FROM calendar_public_links l JOIN calendars c ON c.id = l.calendar_id WHERE c.user_id = ${userId}::uuid
    UNION ALL
    SELECT 'reply_to', s.email, s.reply_to
      FROM account_aliases s JOIN email_accounts e ON e.id = s.account_id
      WHERE e.user_id = ${userId}::uuid AND s.reply_to <> '' AND lower(s.reply_to) <> lower(s.email)
    UNION ALL
    SELECT 'assistant', COALESCE(i.provider, ''), i.base_url
      FROM user_ai_settings i WHERE i.user_id = ${userId}::uuid AND i.enabled AND i.base_url <> ''
    ORDER BY 1, 2, 3`.execute(db);
  return rows;
}

const NOTICES = {
  password_changed: { title: 'Password changed', mail: 'its password was changed' },
  passkey_added: { title: 'Passkey added', mail: 'a passkey was added to it' },
  totp_enabled: {
    title: 'Two-factor authentication turned on',
    mail: 'two-factor authentication was turned on',
  },
  totp_disabled: {
    title: 'Two-factor authentication turned off',
    mail: 'two-factor authentication was turned off',
  },
} as const;

const storeOf = (c: Ctx) => {
  const { db, hub, log } = c.get('deps');
  return new NotificationStore(db, (id, event) => hub.send(id, event), log);
};

/**
 * Tells the user their own change: in the app, and by mail to the recovery address, since whoever is in the session
 * could clear the first. After commit; never fails the request.
 */
export function securityNotice(c: Ctx, userId: string, what: keyof typeof NOTICES): void {
  const { db, log, auth } = c.get('deps');
  const ip = clientIp(c);
  const { title, mail } = NOTICES[what];
  storeOf(c).addQuietly(userId, { kind: 'security', ref: what, title, detail: ip || null });
  if (what === 'password_changed') reviewNotice(c, userId);
  if (smtpDisabled()) return;
  const send = async () => {
    const user = await db
      .selectFrom('users')
      .select(['username', 'recovery_email'])
      .where('id', '=', userId)
      .executeTakeFirst();
    if (!user?.recovery_email) return;
    await auth.mailer.send({
      to: user.recovery_email,
      subject: 'A security change on your Plimail account',
      text: `On the Plimail account "${user.username}", ${mail}${ip ? ` from ${ip}` : ''}.\n\nIf you did not do this, reset your password from the sign-in page or contact your administrator, then look at Settings, Security.`,
    });
  };
  void background(send()).catch((err) => log.warn({ err, what }, 'security notice not sent'));
}

/** After the account was taken back (a new password, a reset, an administrator): points to what still acts, if any. */
export function reviewNotice(c: Ctx, userId: string): void {
  const { db, log } = c.get('deps');
  const add = async () => {
    const items = await stillActing(db, userId);
    if (items.length === 0) return;
    await storeOf(c).add(userId, {
      kind: 'security',
      ref: 'still_acting',
      title: 'Check what still acts for you',
      detail: String(items.length),
    });
  };
  void background(add()).catch((err) => log.warn({ err }, 'review notice not stored'));
}
