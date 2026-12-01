// What every route and middleware can reach: the request variables and the app's dependencies.
import type { MailEngine } from '@plimail/contract';
import type { Database, EventBus, Logger } from '@plimail/core';
import type { AccountsDeps } from './accounts/deps.ts';
import type { CalendarServices } from './calendar/services.ts';
import type { PasswordVerifier, PgpDirectory } from './pgpDirectory.ts';
import type { Session, SessionStore } from './session.ts';
import type { SignatureStore } from './signatureStore.ts';
import type { SystemInfo } from './systemInfo.ts';
import type { WsHub } from './ws/hub.ts';

/** Settings of apps/api that are not in @plimail/core's Config (they are web concerns). */
export type ApiConfig = {
  sessionSecret: string;
  /** `APP_URL`: the public origin. The WebSocket accepts browser connections from it only. */
  appUrl: string | null;
  /** CORS origin: `FRONTEND_URL`, else `APP_URL`, else the Vite dev server. */
  corsOrigin: string;
  /** `TRUST_PROXY_HOPS` > 0: believe `X-Forwarded-Proto`. */
  trustProxy: boolean;
  production: boolean;
};

/** One row of `users` as the guards need it. */
export type UserRecord = { id: string; isAdmin: boolean };

/** User lookups the guards need. The Postgres implementation sits in main.ts; tests use a Map. */
export interface UserDirectory {
  find(userId: string): Promise<UserRecord | null>;
  /** Records activity (`users.last_seen_at`), fire and forget, at most every 5 minutes per user. */
  touchLastSeen(userId: string): void;
}

/** The accounts the health check watches. The Postgres implementation sits in main.ts; tests use an array. */
export interface AccountDirectory {
  /** Ids of every enabled account of every user. */
  listEnabledIds(): Promise<string[]>;
}

export type AppDeps = {
  config: ApiConfig;
  log: Logger;
  sessions: SessionStore;
  users: UserDirectory;
  bus: EventBus;
  hub: WsHub;
  engine: MailEngine;
  /** Postgres (Kysely) on the current schema. */
  db: Database;
  /** What the calendar and contacts routes reach outside the database (CalDAV, SMTP, IMAP, Gravatar). */
  calendar: CalendarServices;
  mailAccounts: AccountsDeps;
  signatures: SignatureStore;
  pgp: PgpDirectory;
  passwords: PasswordVerifier;
  accounts: AccountDirectory;
  system: SystemInfo;
};

export type AppEnv = {
  Variables: {
    session: Session;
    /** Set by the session guard: the signed-in user. */
    userId: string;
    deps: AppDeps;
  };
};
