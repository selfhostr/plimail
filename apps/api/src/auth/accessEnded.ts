// A password reset by mail, and what an administrator does to an account that may be in other hands (a new password,
// signing it out everywhere), end every way in there was, passkeys included, and tell the person.
import type { Database } from '@plimail/core';
import { smtpDisabled } from '@plimail/smtp';
import { background } from '../background.ts';
import type { Ctx } from '../routes/helpers.ts';
import { requestLanguage } from '../systemMail/language.ts';
import { signedOutMail } from '../systemMail/mails.ts';
import type { SignedOutWhy } from '../systemMail/texts.ts';
import { logAuthEvent } from './events.ts';
import { clientIp } from './http.ts';

/** Removes the user's passkeys, in the caller's transaction, which holds the user's row (`FOR UPDATE`). How many. */
export async function removePasskeys(trx: Database, userId: string): Promise<number> {
  const gone = await trx.deleteFrom('passkeys').where('user_id', '=', userId).executeTakeFirst();
  return Number(gone.numDeletedRows);
}

/** After commit: the passkeys gone are in the user's own security log, and a mail to the recovery address says it all. */
export function notifyAccessEnded(
  c: Ctx,
  user: {
    id: string;
    username: string | null;
    recoveryEmail: string | null;
    passkeys: number;
    why: SignedOutWhy;
  },
): void {
  const { db, log, auth } = c.get('deps');
  if (user.passkeys > 0) {
    void logAuthEvent(db, log, 'passkey_removed', {
      userId: user.id,
      username: user.username,
      ip: clientIp(c),
      success: true,
    });
  }
  const to = user.recoveryEmail;
  if (!to || smtpDisabled()) return;
  const send = async () => {
    const lang = await requestLanguage(c, user.id);
    await auth.mailer.send({ to, ...signedOutMail(lang, user.username ?? '', user.why) });
  };
  void background(send()).catch((err) => log.warn({ err }, 'signed out everywhere notice not sent'));
}
