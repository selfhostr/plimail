// What every route and middleware can reach: the request variables and the app's dependencies.
import type { MailEngine } from '@plimail/contract';
import type { Database, EventBus, Logger } from '@plimail/core';
import type { AccountsDeps } from './accounts/deps.ts';
import type { RemoteDavClients } from './addressBooks/clients.ts';
import type { AiServices } from './ai/services.ts';
import type { DeviceLifetimes } from './auth/deviceTokens.ts';
import type { AuthServices } from './auth/services.ts';
import type { CalendarServices } from './calendar/services.ts';
import type { CategoryListDeps } from './categories/sources.ts';
import type { BotPolls } from './chat/bots.ts';
import type { LiveKitConfig } from './chat/livekit.ts';
import type { ChatPusher } from './chat/push.ts';
import type { Rooms } from './chat/rooms.ts';
import type { DavDiscoveryServices } from './davDiscovery/services.ts';
import type { DavAccountState } from './health.ts';
import type { HttpsWatch } from './httpsWatch.ts';
import type { Outbound } from './mail/outbound.ts';
import type { OAuthSignIn } from './oauth/service.ts';
import type { OAuthSettings } from './oauth/settings.ts';
import type { PasswordVerifier, PgpDirectory } from './pgpDirectory.ts';
import type { RulesRunner } from './rules/runner.ts';
import type { SemanticService } from './semantic/service.ts';
import type { SendServices } from './send/sending.ts';
import type { Session, SessionStore, SessionsReplacing } from './session.ts';
import type { SieveConnectOptions } from './sieve/accountSieve.ts';
import type { SignatureStore } from './signatureStore.ts';
import type { SystemInfo } from './systemInfo.ts';
import type { WsHub } from './ws/hub.ts';

/** Settings of apps/api that are not in @plimail/core's Config (they are web concerns). */
export type ApiConfig = {
  sessionSecret: string;
  /** `APP_URL` as its origin (`https://host[:port]`, no trailing slash). The WebSocket accepts browsers from it only. */
  appUrl: string | null;
  /** CORS origin: `FRONTEND_URL`, else `APP_URL`, else the Vite dev server. */
  corsOrigin: string;
  /** `TRUST_PROXY_HOPS` > 0: believe `X-Forwarded-Proto`. */
  trustProxy: boolean;
  /** `TRUST_PROXY_HOPS`: how many `X-Forwarded-For` entries, from the right, are proxies we run. */
  trustProxyHops: number;
  /** `TRUST_PROXY_FROM`: `X-Forwarded-For` is read only from a socket in these addresses or ranges (all if empty). */
  trustProxyFrom?: readonly string[];
  production: boolean;
  /** `FRONTEND_URL` as its origin (the Vite dev server); passkeys also accept it on the same host. */
  frontendUrl: string | null;
  /** `ENCRYPTION_KEY` (64 hex): TOTP secrets and the system email password are stored encrypted with it. */
  encryptionKey: string;
  /** `VAPID_PUBLIC_KEY`, when both VAPID keys are set: web push is configured. */
  vapidPublicKey: string | null;
  /**
   * The origin of `PUSH_RELAY_URL` (https only), when set: native app push goes through it. Left out or null:
   * no relay. Validated with `PUSH_RELAY_TOKEN` at boot (`loadPushRelay`).
   */
  pushRelayOrigin?: string | null;
  /** The other names of that relay (`PUSH_RELAY_PREVIOUS_URLS`): an app may still register under one. */
  pushRelayPreviousOrigins?: string[];
  /**
   * The absolute lifetimes of device tokens (`DEVICE_TOKEN_TTL_DAYS` and co, auth/deviceTokens.ts). Left out:
   * the defaults.
   */
  deviceLifetimes?: DeviceLifetimes;
  /** `BACKUP_MAX_BYTES`: the largest backup upload a restore reads. Left out: 50 MiB. */
  backupMaxBytes?: number;
  /** `CHAT_ATTACHMENT_MAX_BYTES`: the largest chat file (specs/api/chat.md#files). Left out: 25 MB. */
  chatAttachmentMaxBytes?: number;
  /** `GIPHY_API_KEY`: fallback of the key set in the administration. Neither: GIF search is off. Never logged. */
  giphyApiKey?: string | null;
  /** `SETUP_CODE` (auth/setupCode.ts); null: a new code at each start. */
  setupCode?: string | null;
  /**
   * The LiveKit server of the voice rooms (`LIVEKIT_*`, specs/api/chat-rooms.md#media-server). Null or left out:
   * no rooms. Never logged: `apiSecret`.
   */
  livekit?: LiveKitConfig | null;
};

/** One row of `users` as the guards need it. */
/** `sessionEpoch`: user_session_epochs.epoch (0 without a row), see auth/sessionEpoch.ts. */
export type UserRecord = { id: string; isAdmin: boolean; sessionEpoch: number };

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
  /** The remote CardDAV and CalDAV accounts of every user (none when absent). */
  listDav?(): Promise<DavAccountState[]>;
}

export type AppDeps = {
  config: ApiConfig;
  log: Logger;
  /** Rate limits, one-time guards, system email and the user's mail connections (routes/auth.ts and co). */
  auth: AuthServices;
  sessions: SessionStore;
  /** Set by createApp: the restore of a backup tells the requests under way that their session may be gone. */
  sessionsReplacing?: SessionsReplacing;
  /** Set by createApp: what the requests show of the proxy and of plain HTTP, for the administration. */
  httpsWatch?: HttpsWatch;
  users: UserDirectory;
  bus: EventBus;
  hub: WsHub;
  engine: MailEngine;
  /** What the calendar and contacts routes reach outside the database (CalDAV, SMTP, IMAP, Gravatar). */
  calendar: CalendarServices;
  mailAccounts: AccountsDeps;
  /** The fetch of a category source's URL list, and the DNS check of its host (routes/categories.ts). */
  categoryLists: CategoryListDeps;
  signatures: SignatureStore;
  pgp: PgpDirectory;
  passwords: PasswordVerifier;
  accounts: AccountDirectory;
  system: SystemInfo;
  /** Postgres (Kysely) on the current schema. */
  db: Database;
  /** Compose and send (routes/mail-send.ts). */
  send: SendServices;
  /**
   * The inbox rules engine (routes/rules.ts). Absent until main.ts wires the engine of #87: "run now" and the
   * dry run then answer 503 `rules_unavailable`; the lists work without it.
   */
  rules?: RulesRunner;
  /**
   * Linking Google and Microsoft accounts with OAuth (routes/oauth.ts). Absent, or a provider missing from its
   * `config`: that sign-in is not offered (`integrations.status` says so, the start routes refuse).
   */
  oauth?: OAuthSignIn;
  /**
   * The OAuth clients in use and what an admin sets in Réglages (`integrations.list`, `.save`, `.delete`):
   * main.ts shares `clients` with the token refresh and `signIn()` with `oauth`.
   */
  oauthSettings: OAuthSettings;
  /** The AI assistant (routes/ai.ts). Absent: off, as with an empty `AI_PROVIDERS`. */
  ai?: AiServices;
  /** Search by meaning (specs/search-semantic.md): the indexer and the vector leg of the search. Absent: full-text only. */
  semantic?: SemanticService;
  /** ManageSieve port, deadline and extra CA for the server filters routes (tests). Default: port 4190. */
  sieve?: SieveConnectOptions;
  /**
   * The CardDAV and CalDAV-task clients of routes/addressBooks.ts and routes/tasks.ts. Absent in production:
   * built from `calendar.transport` and `mailAccounts.resolveHost` (addressBooks/clients.ts). Tests set doubles.
   */
  remoteDav?: RemoteDavClients;
  /**
   * The CalDAV/CardDAV discovery of a mail account (routes/davDiscovery.ts). Absent in production: built
   * on the guarded outbound fetch and `mailAccounts.discoveryDns` (davDiscovery/services.ts). Tests set doubles.
   */
  davDiscovery?: DavDiscoveryServices;
  /**
   * The fetch of calendars subscribed to by URL (calendar/subscriptions.ts). Absent in production: the guarded
   * outbound fetch (mail/outbound.ts). Tests set a double.
   */
  calendarFeeds?: Outbound;
  /** The chat's fetches of Giphy and the GIF hosts (chat/gifs.ts). Absent in production: the guarded fetch. */
  chatOutbound?: Outbound;
  /**
   * Chat pushes to the native apps (chat/push.ts). Absent: no chat push (no VAPID pair or no relay).
   */
  chatPush?: ChatPusher;
  /**
   * The voice rooms (chat/rooms.ts): who is in each room, the join tokens, the removal of whoever loses access.
   * main.ts makes and runs it; absent, the routes make one that is not run in the background (tests).
   */
  rooms?: Rooms;
  /**
   * The bots' long polls (chat/bots.ts): main.ts makes it and ends it at shutdown; absent, the routes make one
   * (tests).
   */
  botPolls?: BotPolls;
  /** Backup settings for tests: a cheaper passphrase derivation (scrypt N = 2^kdfLogN). Default 2^17. */
  backup?: { kdfLogN?: number; maxFileBytes?: number };
};

export type AppEnv = {
  Variables: {
    session: Session;
    /** Set by the session guard: the signed-in user. */
    userId: string;
    /** Set by a route whose failure says why (keepsItsWords, guards.ts). */
    saysWhy?: boolean;
    deps: AppDeps;
  };
};
