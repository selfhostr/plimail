// A password reset by mail, and what an administrator does to an account that may be in other hands (a new password,
// signing it out everywhere), end every way in there was, passkeys included, and tell the person.
import type { Database } from '@plimail/core';
import { smtpDisabled } from '@plimail/smtp';
import type { Ctx } from '../routes/helpers.ts';
import { logAuthEvent } from './events.ts';
import { clientIp } from './http.ts';

/** Removes the user's passkeys, in the caller's transaction, which holds the user's row (`FOR UPDATE`). How many. */
export async function removePasskeys(trx: Database, userId: string): Promise<number> {
  const gone = await trx.deleteFrom('passkeys').where('user_id', '=', userId).executeTakeFirst();
  return Number(gone.numDeletedRows);
}

const WHY = {
  reset: 'Its password was reset with a link sent to this address.',
  password: 'An administrator set a new password for it.',
  revoked: 'An administrator signed it out everywhere.',
};

/** After commit: the passkeys gone are in the user's own security log, and a mail to the recovery address says it all. */
export function notifyAccessEnded(
  c: Ctx,
  user: {
    id: string;
    username: string | null;
    recoveryEmail: string | null;
    passkeys: number;
    why: keyof typeof WHY;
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
  if (!user.recoveryEmail || smtpDisabled()) return;
  void auth.mailer
    .send({
      to: user.recoveryEmail,
      subject: 'Your Plimail account was signed out everywhere',
      text: `The Plimail account "${user.username ?? ''}" was signed out everywhere. ${WHY[user.why]}\n\nEvery browser and app was signed out, and its passkeys, trusted browsers and API tokens were removed. Sign in with the password, then add again the passkeys you use, in Settings, Security.\n\nIf you did not expect this, contact your administrator.`,
    })
    .catch((err) => log.warn({ err }, 'signed out everywhere notice not sent'));
}
