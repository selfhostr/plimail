// What the auth routes need beyond the database: limits, one-time guards, system email, and
// starting or stopping the user's mail accounts on sign-in and sign-out.
import type { MailEngine } from '@plimail/contract';
import type { Database, Logger } from '@plimail/core';
import { isPublicHost } from './hosts.ts';
import { MemoryOnceGuard, MemoryRateLimiter, type OnceGuard, type RateLimiter } from './limits.ts';
import { type SendOptions, SystemEmailNotConfigured, type SystemMail, type SystemMailer } from './mailer.ts';
import type { SetupCode } from './setupCode.ts';

/** The user's mail accounts, as sign-in and sign-out see them. Fire and forget: errors are logged. */
export interface MailConnections {
  connectUser(userId: string): void;
  disconnectUser(userId: string): Promise<void>;
}

export type AuthServices = {
  limiter: RateLimiter;
  once: OnceGuard;
  mailer: SystemMailer;
  mail: MailConnections;
  /** SSRF guard for push endpoints (hosts.ts); tests replace the DNS lookup. */
  isPublicHost: (host: string) => Promise<boolean>;
  now: () => number;
  /** What the first sign-up must give while there is no user (setupCode.ts). Null, not asked: tests only. */
  setupCode: SetupCode | null;
};

/** Starts and stops each enabled account of the user on the engine. */
export class EngineMailConnections implements MailConnections {
  private readonly db: Database;
  private readonly engine: MailEngine;
  private readonly log: Logger;

  constructor(db: Database, engine: MailEngine, log: Logger) {
    this.db = db;
    this.engine = engine;
    this.log = log;
  }

  private async accountIds(userId: string): Promise<string[]> {
    const rows = await this.db
      .selectFrom('email_accounts')
      .select('id')
      .where('user_id', '=', userId)
      .where('enabled', '=', true)
      .execute();
    return rows.map((r) => r.id);
  }

  connectUser(userId: string): void {
    this.accountIds(userId)
      .then((ids) => Promise.all(ids.map((id) => this.engine.start(id))))
      .catch((err) => this.log.error({ err, userId }, 'starting the user accounts failed'));
  }

  async disconnectUser(userId: string): Promise<void> {
    try {
      const ids = await this.accountIds(userId);
      await Promise.all(ids.map((id) => this.engine.stop(id)));
    } catch (err) {
      this.log.error({ err, userId }, 'stopping the user accounts failed');
    }
  }
}

/** Records calls instead of acting (tests). */
export class RecordingMailConnections implements MailConnections {
  readonly connected: string[] = [];
  readonly disconnected: string[] = [];
  connectUser(userId: string): void {
    this.connected.push(userId);
  }
  async disconnectUser(userId: string): Promise<void> {
    this.disconnected.push(userId);
  }
}

/**
 * Keeps the mail instead of sending it (tests). `fail` makes every send throw: `true` as an unset
 * system email, a string as that server error. `verifyError` makes `verify()` throw it.
 */
export class RecordingMailer implements SystemMailer {
  readonly sent: Array<SystemMail & { opts?: SendOptions }> = [];
  fail: boolean | string = false;
  verifyError: string | null = null;
  verified = 0;
  lastFailure?(): { at: string; message: string } | null;
  clearFailure?(): void;
  async send(mail: SystemMail, opts?: SendOptions): Promise<void> {
    if (this.fail === true) throw new SystemEmailNotConfigured();
    if (typeof this.fail === 'string') throw new Error(this.fail);
    this.sent.push(opts ? { ...mail, opts } : mail);
  }
  async verify(): Promise<void> {
    this.verified++;
    if (this.verifyError) throw new Error(this.verifyError);
  }
  async configured(): Promise<boolean> {
    return this.fail !== true;
  }
}

export function createAuthServices(
  mailer: SystemMailer,
  mail: MailConnections,
  setupCode: SetupCode | null,
  now: () => number = Date.now,
): AuthServices & { prune(): void } {
  const limiter = new MemoryRateLimiter(now);
  const once = new MemoryOnceGuard(now);
  return {
    limiter,
    once,
    mailer,
    mail,
    isPublicHost,
    now,
    setupCode,
    prune() {
      limiter.prune();
      once.prune();
    },
  };
}
