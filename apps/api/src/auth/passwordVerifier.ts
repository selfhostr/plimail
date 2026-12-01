// The PasswordVerifier of pgpDirectory.ts (used by `pgp.verifyPassword`): bcrypt against the user's
// account password, behind the login limiter of the sign-in form.
import type { Database, Logger } from '@plimail/core';
import type { PasswordCheck, PasswordVerifier } from '../pgpDirectory.ts';
import { logAuthEvent } from './events.ts';
import { consumeLoginAttempt, type RateLimiter } from './limits.ts';
import { verifyPassword } from './password.ts';

export class AuthPasswordVerifier implements PasswordVerifier {
  private readonly db: Database;
  private readonly limiter: RateLimiter;
  private readonly log: Logger;

  constructor(db: Database, limiter: RateLimiter, log: Logger) {
    this.db = db;
    this.limiter = limiter;
    this.log = log;
  }

  async verify(userId: string, password: string, address: string): Promise<PasswordCheck> {
    const user = await this.db
      .selectFrom('users')
      .select(['username', 'password_hash'])
      .where('id', '=', userId)
      .executeTakeFirst();
    if (!user?.password_hash) return { status: 'ok', hasPassword: false, ok: false };
    const attempt = consumeLoginAttempt(this.limiter, user.username.toLowerCase().trim(), address);
    if (attempt.limited) {
      return { status: 'limited', retryAfterSeconds: Math.max(1, Math.ceil(attempt.resetMs / 1000)) };
    }
    const ok = await verifyPassword(password, user.password_hash);
    if (ok) attempt.succeeded();
    else {
      void logAuthEvent(this.db, this.log, 'login_fail', {
        userId,
        username: user.username,
        ip: address,
        success: false,
      });
    }
    return { status: 'ok', hasPassword: true, ok };
  }
}
