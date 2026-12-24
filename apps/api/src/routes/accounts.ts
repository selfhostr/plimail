// Accounts (specs/api/accounts.md): CRUD, autodiscovery, sidebar order, aliases, reconnect, reindex and the
// choice of synced folders.
// The password is encrypted here (`enc:v1:` of @plimail/core) and never leaves the API; the mail connection
// itself belongs to the MailEngine, which this module starts, stops and asks about.
import { accountsRoutes, adminRoutes } from '@plimail/contract';
import { decrypt, encrypt } from '@plimail/core';
import { SmtpDisabledError } from '@plimail/smtp';
import type { Context } from 'hono';
import type { z } from 'zod';
import {
  cleanCode,
  codeHash,
  MAX_ATTEMPTS,
  normalizeAddress,
  provesAddress,
  sameHash,
  verificationKey,
} from '../accounts/addressVerification.ts';
import { discoverAccountSettings } from '../accounts/autodiscover.ts';
import { addressVerifier, type VerificationState } from '../accounts/autoVerify.ts';
import { classifyAccountError } from '../accounts/errorCodes.ts';
import { IMAP_PORTS, SMTP_PORTS, validateHost, validatePort } from '../accounts/hosts.ts';
import type { ProbeResult } from '../accounts/probe.ts';
import {
  AccountLimitError,
  type AccountPatch,
  type AccountRow,
  type AliasRow,
  type JmapSettings,
  type NewAccount,
} from '../accounts/store.ts';
import { createKeyedSerializer, ReconnectQueue } from '../accounts/support.ts';
import { setSyncedFolders } from '../accounts/syncedFolders.ts';
import { syncStatusOf } from '../accounts/syncStatus.ts';
import {
  hasHeaderInjectionChars,
  normalizeAccountIcon,
  normalizeAddressList,
  passwordMissingForChange,
  ValidationError,
} from '../accounts/validation.ts';
import { clientIp } from '../auth/http.ts';
import { rateLimitAddress } from '../auth/limits.ts';
import { SystemEmailNotConfigured } from '../auth/mailer.ts';
import { addressProved } from '../calendar/shareHolders.ts';
import type { AppEnv } from '../env.ts';
import type { EngineExtras } from '../mail/engine.ts';
import { protocolRefusal } from '../mail/protocolEngine.ts';
import { signInMethod } from '../oauth/method.ts';
import type { InputPart, RouteModule } from '../route.ts';
import { appSieve } from '../sieve/accountSieve.ts';
import { repliesOnServer, STOP_FILTERS_WAIT_MS, stopServerFilters } from '../sieve/stopServerFilters.ts';
import { sanitizeSignatureHtml } from '../signatureHtml.ts';
import { byId } from './helpers.ts';

const [
  list,
  create,
  reorder,
  autodiscover,
  update,
  remove,
  reconnect,
  listAliases,
  createAlias,
  updateAlias,
  deleteAlias,
  reindex,
  updateNotificationFolders,
  testConnection,
  setSynced,
  sendVerification,
  confirmVerification,
] = accountsRoutes;

const AUTODISCOVER_PER_MINUTE = 20;
const TESTS_PER_MINUTE = 10;
/** Each create starts an IMAP connection, each reconnect another login: per-user minute budgets. */
export const CREATES_PER_MINUTE = 10;
export const RECONNECTS_PER_MINUTE = 20;
/** Edits of a connection a user may make per minute: each one logs in to the mail server. */
export const CONNECTION_EDITS_PER_MINUTE = 20;
/**
 * Logins a user may ask for with a typed password, on one mailbox of one server, in ten minutes: adding,
 * testing and editing count together, over all of the user's accounts. The engine's own wait after a refused
 * password (5 min and more) starts over at each of them, so without this Plimail could be used to guess a
 * password, and the mail server would ban the instance's address for everybody.
 */
export const LOGINS_PER_MAILBOX = 15;
const LOGINS_WINDOW_MS = 10 * 60_000;
/** Most mail accounts one user may have: each one holds IMAP connections and a sync loop. */
export const MAX_ACCOUNTS_PER_USER = 50;
const SIGNATURE_MOVED = {
  error: 'Signatures are now edited in Settings > Signatures. Reload the page to use it.',
  code: 'signature_moved' as const,
};
const BAD_ADDRESS = 'A valid email address is required';
const SIGNATURE_NAME_MAX = 200;

const iso = (d: Date | null): string | null => (d ? d.toISOString() : null);
const clean = (html: string | null | undefined): string | null =>
  html ? sanitizeSignatureHtml(html) || null : null;
const nameOf = (name: string, email: string): string => {
  const n = name.trim();
  return !n || n.toLowerCase() === email.toLowerCase() ? email : `${n} (${email})`;
};

/** What the API returns of an account: no password, no token; the signature sanitized on every read. */
export function publicAccount(a: AccountRow, verified = false, verification: VerificationState = null) {
  return {
    id: a.id,
    name: a.name,
    sender_name: a.sender_name,
    email_address: a.email_address,
    color: a.color,
    icon: a.icon,
    protocol: a.protocol,
    imap_host: a.imap_host,
    imap_port: a.imap_port,
    imap_tls: a.imap_tls,
    imap_skip_tls_verify: a.imap_skip_tls_verify,
    smtp_host: a.smtp_host,
    smtp_port: a.smtp_port,
    smtp_tls: a.smtp_tls,
    auth_user: a.auth_user,
    smtp_auth_user: a.smtp_auth_user,
    oauth_provider: (a.oauth_provider as 'microsoft' | 'google' | null) ?? null,
    oauth_public_client: a.oauth_public_client,
    enabled: a.enabled,
    include_in_unified_inbox: a.include_in_unified_inbox,
    notifications_muted: a.notifications_muted,
    notifications: a.notifications_muted ? ('none' as const) : a.notification_places,
    notificationFolders: a.notification_folders,
    last_sync: iso(a.last_sync),
    sync_error: a.sync_error,
    sync_error_code: a.sync_error_code,
    sort_order: a.sort_order,
    folder_mappings: a.folder_mappings ?? {},
    signature: clean(a.signature),
    signature_id: a.signature_id,
    signature_enabled: a.signature_enabled,
    created_at: iso(a.created_at),
    categorization_enabled: a.categorization_enabled,
    auto_cc_addresses: a.auto_cc_addresses,
    auto_bcc_addresses: a.auto_bcc_addresses,
    verified,
    verification,
  };
}

export const publicAlias = (a: AliasRow) => ({
  id: a.id,
  account_id: a.account_id,
  name: a.name,
  email: a.email,
  reply_to: a.reply_to,
  signature: clean(a.signature),
  signature_id: a.signature_id,
  created_at: iso(a.created_at),
});

/** The message the old API gave for a body that does not parse, by field. */
function bodyMessage(fields: Record<string, string>, error: z.ZodError): string | null {
  const key = error.issues[0]?.path[0];
  return typeof key === 'string' ? (fields[key] ?? null) : null;
}

/**
 * A port the contract cannot read as a number (`"abc"`, `""`, `993.5`) answers as the old port check did:
 * `IMAP: Port abc is not a valid port number`, with the value as sent.
 */
async function portMessage(c: Context<AppEnv>, error: z.ZodError): Promise<string | null> {
  const key = error.issues[0]?.path[0];
  if (key !== 'imap_port' && key !== 'smtp_port') return null;
  const sent = await c.req.json().then(
    (b: Record<string, unknown>) => b[key],
    () => undefined,
  );
  return `${key === 'imap_port' ? 'IMAP' : 'SMTP'}: Port ${sent} is not a valid port number`;
}

/** The refusal of `passwordMissingForChange`. The code is the one the apps know, from when only the host counted. */
const passwordNeeded = (password: 'imap' | 'smtp') => ({
  error: `Type the ${password === 'smtp' ? 'SMTP ' : ''}password again to change the connection: the stored one is only sent where it already goes`,
  code: 'password_required_for_host' as const,
  password,
});

/** The host of a URL, a bare host or an origin as typed; null when it reads as none. */
function hostOf(url: string | null): string | null {
  if (!url) return null;
  try {
    return new URL(url.includes('://') ? url : `https://${url}`).host.toLowerCase();
  } catch {
    return null;
  }
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const badId = (c: Context<AppEnv>, _part: InputPart, error: z.ZodError) =>
  c.json({ error: `Invalid ${error.issues[0]?.path[0] === 'aliasId' ? 'aliasId' : 'id'}` }, 400);

export const registerAccountRoutes: RouteModule = (api) => {
  const { deps } = api;
  const { store, policy } = deps.mailAccounts;
  const acc = deps.mailAccounts;
  const log = deps.log;
  const engine = deps.engine;
  const verifier = addressVerifier(deps);
  const serialized = createKeyedSerializer();
  const reconnects = new ReconnectQueue();
  const reindexing = new Set<string>();

  const seal = (value: string | null | undefined) => encrypt(value, acc.encryptionKey);
  const ownerId = (c: Context<AppEnv>) => c.get('userId');
  const notFound = (c: Context<AppEnv>) => c.json({ error: 'Account not found' }, 404);

  /**
   * Starts the account's connection (`reconnect`: forgets the engine's error and backoff first); what
   * happens is recorded on the account, never lost.
   */
  async function connect(row: AccountRow, how: 'start' | 'reconnect' = 'start'): Promise<void> {
    try {
      await (how === 'reconnect' ? engine.reconnect(row.id) : engine.start(row.id));
      if (engine.health(row.id).connected) await store.setSyncError(row.id, null, null);
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      log.warn({ err, accountId: row.id }, 'account connection failed');
      const authFailure = /auth|credential|login|password/i.test(detail);
      await store
        .setSyncError(row.id, detail, classifyAccountError(row, detail, { authFailure }))
        .catch(() => {});
      throw err;
    }
  }

  /**
   * `imap_skip_tls_verify=true` is only accepted while the admin allows insecure TLS. The old backend
   * accepted it and ignored it at connection time; refusing at write time tells the user instead of leaving
   * an account that silently verifies certificates. The engine has no SMTP counterpart of the flag.
   */
  const INSECURE_TLS_REFUSED =
    'Skipping TLS verification is not allowed: admin must enable "Allow insecure TLS"';

  /** Counts one login asked for with a typed password; the 429 answer once the mailbox had too many. */
  function tooManyLogins(
    c: Context<AppEnv>,
    host: string | null | undefined,
    login: string | null | undefined,
  ) {
    const mailbox = [host, login].map((v) => (v ?? '').trim().toLowerCase()).join('\n');
    const key = `account-login:${ownerId(c)}:${mailbox}`;
    const rate = acc.rateLimiter.consume(key, LOGINS_PER_MAILBOX, LOGINS_WINDOW_MS);
    if (!rate.limited) return null;
    c.header('Retry-After', String(Math.max(1, Math.ceil(rate.resetMs / 1000))));
    return c.json({ error: 'Too many sign-in attempts for this mailbox, try again in a few minutes' }, 429);
  }

  /** What `tooManyLogins` counts a JMAP account under: its server, or its domain before one is known. */
  const jmapServer = (url: string | null | undefined, email: string) =>
    hostOf(url ?? null) ?? email.split('@').pop();

  /** Validates a host and port pair as `IMAP` or `SMTP`; the error text, or null. */
  async function checkServer(
    label: 'IMAP' | 'SMTP',
    host: string | null | undefined,
    port: number | null | undefined,
    settings: { allowPrivateHosts: boolean; allowNonstandardPorts: boolean },
  ): Promise<string | null> {
    if (host) {
      const err = await validateHost(host, acc.resolveHost, { allowPrivate: settings.allowPrivateHosts });
      if (err) return `${label}: ${err}`;
    }
    if (port !== undefined && port !== null) {
      const allowed = label === 'IMAP' ? IMAP_PORTS : SMTP_PORTS;
      const err = validatePort(port, allowed, settings.allowNonstandardPorts || acc.allowAnyPort);
      if (err) return `${label}: ${err}`;
    }
    return null;
  }

  /** The account as the API returns it, with whether its address is proven. */
  async function shown(row: AccountRow) {
    const [proof] = await store.addressVerifications([row.id]);
    return withSyncStatus(
      publicAccount(row, provesAddress(proof, row.email_address), verifier.state(row, proof)),
    );
  }

  /** Adds the engine's live view of the account's sync (`sync_status`). */
  function withSyncStatus<A extends { id: string; last_sync: string | null }>(a: A) {
    return { ...a, sync_status: syncStatusOf(engine.health(a.id), a.last_sync) };
  }

  /**
   * Finds and signs in to the session of a JMAP account (`accounts.create`, `accounts.test`): an API token
   * goes as Bearer, else the user name (default: the address) and password as Basic.
   */
  async function probeJmap(
    body: {
      email_address?: string;
      auth_user?: string | null;
      auth_pass?: string | null;
      jmap_token?: string;
    },
    where: { url: string | null; stored?: { user: string | null; secret: string; host: string | null } },
  ): Promise<
    | { error: string; code?: 'password_required_for_host' }
    | {
        probe: ProbeResult;
        sessionUrl: string;
        jmapAccountId: string | null;
        user: string | null;
        secret: string;
      }
    | { probe: ProbeResult; sessionUrl: null; jmapAccountId: null; user: string | null; secret: string }
  > {
    const email = (body.email_address ?? '').trim();
    if (!email.includes('@')) return { error: BAD_ADDRESS };
    if (body.jmap_token && body.auth_pass) return { error: 'Give a password or an API token, not both' };
    let user: string | null;
    let secret: string;
    let onlyHost: string | undefined;
    if (body.jmap_token) {
      user = null;
      secret = body.jmap_token;
    } else if (body.auth_pass) {
      user = body.auth_user?.trim() || email;
      secret = body.auth_pass;
    } else if (where.stored) {
      ({ user, secret } = where.stored);
      onlyHost = where.stored.host ?? '';
    } else return { error: 'Password or API token required' };
    if ([email, user ?? ''].some((v) => hasHeaderInjectionChars(v))) {
      return { error: 'Name and email address cannot contain control characters' };
    }
    const settings = await policy.get();
    const r = await acc.prober.jmap(
      {
        url: where.url,
        email,
        auth:
          user === null
            ? { type: 'bearer', token: secret }
            : { type: 'basic', username: user, password: secret },
        ...(onlyHost === undefined ? {} : { onlyHost }),
      },
      settings,
      acc.testTimeoutMs,
    );
    return { ...r, user, secret } as never;
  }

  api.route(list, async (c) => {
    const rows = await store.list(ownerId(c));
    const aliases = await store.aliasesOf(rows.map((r) => r.id));
    const proofs = new Map(
      (await store.addressVerifications(rows.map((r) => r.id))).map((v) => [v.account_id, v]),
    );
    return c.json(
      rows.map((r) => ({
        ...withSyncStatus(
          publicAccount(
            r,
            provesAddress(proofs.get(r.id), r.email_address),
            verifier.state(r, proofs.get(r.id)),
          ),
        ),
        aliases: aliases.filter((a) => a.account_id === r.id).map(publicAlias),
      })),
      200,
    );
  });

  api.route(
    create,
    async (c, { body }) => {
      const userId = ownerId(c);
      const rate = acc.rateLimiter.consume(`account-create:${userId}`, CREATES_PER_MINUTE, 60_000);
      if (rate.limited) {
        c.header('Retry-After', String(Math.max(1, Math.ceil(rate.resetMs / 1000))));
        return c.json({ error: 'Too many accounts added, try again in a minute' }, 429);
      }
      if ((await store.list(userId)).length >= MAX_ACCOUNTS_PER_USER)
        return c.json({ error: `Too many accounts (max ${MAX_ACCOUNTS_PER_USER})` }, 400);
      const icon = normalizeAccountIcon(body.icon);
      if (icon.error !== undefined) return c.json({ error: icon.error }, 400);
      if (hasHeaderInjectionChars(body.name) || hasHeaderInjectionChars(body.email_address)) {
        return c.json({ error: 'Name and email address cannot contain control characters' }, 400);
      }
      if (body.sender_name && hasHeaderInjectionChars(body.sender_name)) {
        return c.json({ error: 'Sender name cannot contain control characters' }, 400);
      }
      const protocol = body.protocol ?? 'imap';
      const refused = protocolRefusal(protocol);
      if (refused) return c.json({ error: refused }, 400);
      const settings = await policy.get();
      // JMAP: the session is found and signed in to before anything is saved (its URL and mail account are
      // stored with the row); the IMAP and SMTP fields do not apply.
      let jmap: { settings: JmapSettings; user: string | null; secret: string } | null = null;
      if (protocol === 'jmap') {
        const busy = tooManyLogins(
          c,
          jmapServer(body.jmap_session_url?.trim(), body.email_address),
          body.auth_user || body.email_address,
        );
        if (busy) return busy;
        const found = await probeJmap(
          { ...body, email_address: body.email_address.trim() },
          { url: body.jmap_session_url?.trim() || null },
        );
        if ('error' in found) return c.json({ error: found.error }, 400);
        if (!found.probe.ok) return c.json({ error: found.probe.error }, 400);
        if (!found.sessionUrl || !found.jmapAccountId)
          return c.json({ error: 'JMAP: no mail account in the session' }, 400);
        jmap = {
          settings: { sessionUrl: found.sessionUrl, jmapAccountId: found.jmapAccountId },
          user: found.user,
          secret: found.secret,
        };
      } else {
        const imapError = await checkServer(
          'IMAP',
          body.imap_host,
          body.imap_host ? (body.imap_port ?? 993) : undefined,
          settings,
        );
        if (imapError) return c.json({ error: imapError }, 400);
        const smtpError = await checkServer(
          'SMTP',
          body.smtp_host,
          body.smtp_host ? (body.smtp_port ?? 587) : undefined,
          settings,
        );
        if (smtpError) return c.json({ error: smtpError }, 400);
        if (body.imap_skip_tls_verify === true && !settings.allowInsecureTls) {
          return c.json({ error: INSECURE_TLS_REFUSED }, 400);
        }
        const busy = body.auth_pass
          ? tooManyLogins(c, body.imap_host, body.auth_user || body.email_address)
          : null;
        if (busy) return busy;
      }

      const imapPort = body.imap_port ?? 993;
      let account: AccountRow;
      try {
        const values: NewAccount = {
          name: body.name,
          sender_name: body.sender_name || null,
          email_address: body.email_address,
          color: body.color ?? '#6366f1',
          icon: icon.value,
          protocol,
          imap_host: jmap ? null : (body.imap_host ?? null),
          imap_port: imapPort,
          imap_tls: imapPort % 1000 === 993,
          imap_skip_tls_verify: jmap ? false : !!body.imap_skip_tls_verify,
          smtp_host: jmap ? null : (body.smtp_host ?? null),
          smtp_port: body.smtp_port ?? 587,
          smtp_tls: body.smtp_tls ?? 'STARTTLS',
          auth_user: jmap ? jmap.user : (body.auth_user ?? null),
          auth_pass: seal(jmap ? jmap.secret : body.auth_pass) ?? null,
          smtp_auth_user: jmap ? null : body.smtp_auth_user || null,
          smtp_auth_pass: jmap ? null : seal(body.smtp_auth_pass) || null,
          signature: clean(body.signature),
          signature_enabled: body.signature_enabled ?? true,
        };
        try {
          account = await store.insert(userId, values, {
            max: MAX_ACCOUNTS_PER_USER,
            ...(jmap ? { jmap: jmap.settings } : {}),
          });
        } catch (err) {
          // A concurrent create took the last slot after the early check above.
          if (err instanceof AccountLimitError)
            return c.json({ error: `Too many accounts (max ${MAX_ACCOUNTS_PER_USER})` }, 400);
          throw err;
        }
        // A library name is at most 200 characters: past that the old library refused the entry and the
        // account kept its own copy, unadopted.
        if (account.signature && nameOf(account.name, account.email_address).length <= SIGNATURE_NAME_MAX) {
          try {
            const entry = await store.adoptSignature(
              userId,
              { accountId: account.id },
              { name: nameOf(account.name, account.email_address), html: account.signature },
            );
            if (entry) account = { ...account, signature_id: entry.id, signature: entry.html || null };
          } catch (err) {
            // The account keeps the copy it was created with; only the library entry is missing.
            log.warn({ err, accountId: account.id }, 'could not add the account signature to the library');
          }
        }
      } catch (err) {
        log.error({ err }, 'account creation failed');
        return c.json({ error: 'Failed to add account' }, 500);
      }
      // The connection is not tested before saving: a wrong password shows up as sync_error on the account.
      if (jmap)
        (engine as typeof engine & { register?(id: string, p: string): void }).register?.(account.id, 'jmap');
      connect(account).catch(() => {});
      // The address is verified on its own, in the background: this answer neither waits for it nor fails with it.
      verifier.startInBackground(account, rateLimitAddress(clientIp(c)), c.req.header('accept-language'));
      return c.json(withSyncStatus(publicAccount(account)), 200);
    },
    {
      onInvalid: async (c, _part, error) => {
        const port = await portMessage(c, error);
        if (port) return c.json({ error: port }, 400);
        const message = bodyMessage(
          {
            name: 'Name and email required',
            email_address: 'Name and email required',
            icon: 'icon must be a string',
            signature_enabled: 'signature_enabled must be a boolean',
          },
          error,
        );
        return c.json({ error: message ?? `Invalid body: ${error.issues[0]?.message}` }, 400);
      },
    },
  );

  api.route(
    reorder,
    async (c, { body }) => {
      try {
        if (!(await store.setOrder(ownerId(c), body.ids))) {
          return c.json({ error: 'ids must list each of your accounts once' }, 409);
        }
        return c.json({ ok: true as const }, 200);
      } catch (err) {
        log.error({ err }, 'reordering accounts failed');
        return c.json({ error: 'Failed to reorder accounts' }, 500);
      }
    },
    { onInvalid: (c) => c.json({ error: 'ids must list your accounts' }, 400) },
  );

  api.route(
    autodiscover,
    async (c, { body }) => {
      if (!body.email.trim()) return c.json({ error: BAD_ADDRESS }, 400);
      const rate = acc.rateLimiter.consume(`autodiscover:${ownerId(c)}`, AUTODISCOVER_PER_MINUTE, 60_000);
      if (rate.limited) {
        c.header('Retry-After', String(Math.ceil(rate.resetMs / 1000)));
        return c.json({ error: 'Too many lookups, try again in a minute' }, 429);
      }
      try {
        const settings = await policy.get();
        const found = await discoverAccountSettings(body.email, {
          allowPrivate: settings.allowPrivateHosts,
          allowNonstandardPorts: settings.allowNonstandardPorts || acc.allowAnyPort,
          dns: acc.discoveryDns,
          fetchText: acc.fetchText,
        });
        if (!found) return c.json({ error: BAD_ADDRESS }, 400);
        const { caldavFromSrv: _internal, ...answer } = found;
        const signIn = signInMethod(deps.oauth, answer.oauth, answer.microsoftAccount === 'personal');
        return c.json(
          { ...answer, provider: answer.oauth ?? 'imap', signIn, oauthAvailable: signIn === 'redirect' },
          200,
        );
      } catch (err) {
        log.warn({ err }, 'autodiscovery failed');
        return c.json({ error: 'Could not look up the settings for this address' }, 502);
      }
    },
    { onInvalid: (c) => c.json({ error: BAD_ADDRESS }, 400) },
  );

  api.route(
    update,
    async (c, { params, body }) => {
      const userId = ownerId(c);
      const owned = await store.find(userId, params.id);
      if (!owned) return notFound(c);
      const updates: Record<string, unknown> = { ...body };

      if ('signature' in updates) {
        // The old settings form sends the signature back on every save: unchanged is ignored, changed is refused.
        if (clean(updates.signature as string | null) !== clean(owned.signature))
          return c.json(SIGNATURE_MOVED, 409);
        delete updates.signature;
      }
      if (owned.oauth_provider) {
        // The server and the passwords belong to the sign-in: no request can point it at another server.
        for (const f of [
          'imap_host',
          'imap_port',
          'imap_tls',
          'imap_skip_tls_verify',
          'smtp_host',
          'smtp_port',
          'smtp_tls',
          'auth_pass',
          'smtp_auth_user',
          'smtp_auth_pass',
        ]) {
          delete updates[f];
        }
        if ('auth_user' in updates && !String(updates.auth_user ?? '').trim()) delete updates.auth_user;
      }
      if (owned.protocol === 'jmap') {
        // A JMAP account has its session URL, no IMAP or SMTP server: a form that sends those back changes
        // nothing. A user name present means Basic, absent an API token: it is never removed here.
        for (const f of [
          'imap_host',
          'imap_port',
          'imap_tls',
          'imap_skip_tls_verify',
          'smtp_host',
          'smtp_port',
          'smtp_tls',
          'smtp_auth_user',
          'smtp_auth_pass',
        ]) {
          delete updates[f];
        }
        if ('auth_user' in updates && (!owned.auth_user || !String(updates.auth_user ?? '').trim()))
          delete updates.auth_user;
      }
      // A sign-in at Google or Microsoft has no password here.
      const missing = owned.oauth_provider ? null : passwordMissingForChange(owned, updates);
      if (missing) return c.json(passwordNeeded(missing), 400);
      if ('name' in updates && hasHeaderInjectionChars(updates.name)) {
        return c.json({ error: 'Name cannot contain control characters' }, 400);
      }
      if ('sender_name' in updates && hasHeaderInjectionChars(updates.sender_name)) {
        return c.json({ error: 'Sender name cannot contain control characters' }, 400);
      }
      if ('icon' in updates) {
        const icon = normalizeAccountIcon(updates.icon);
        if (icon.error !== undefined) return c.json({ error: icon.error }, 400);
        updates.icon = icon.value;
      }
      const settings = await policy.get();
      const imapError = await checkServer(
        'IMAP',
        updates.imap_host as string | null | undefined,
        updates.imap_port as number | undefined,
        settings,
      );
      if (imapError) return c.json({ error: imapError }, 400);
      const smtpError = await checkServer(
        'SMTP',
        updates.smtp_host as string | null | undefined,
        updates.smtp_port as number | undefined,
        settings,
      );
      if (smtpError) return c.json({ error: smtpError }, 400);
      // Only turning the flag on is refused: a form that sends back an old `true` unchanged must still save.
      if (
        updates.imap_skip_tls_verify === true &&
        !owned.imap_skip_tls_verify &&
        !settings.allowInsecureTls
      ) {
        return c.json({ error: INSECURE_TLS_REFUSED }, 400);
      }

      // Implicit TLS on any x993 port, STARTTLS elsewhere: the old backend's rule, kept as is.
      if ('imap_port' in updates) updates.imap_tls = Number(updates.imap_port) % 1000 === 993;

      try {
        if ('auto_cc_addresses' in updates) {
          updates.auto_cc_addresses = normalizeAddressList(updates.auto_cc_addresses, 'Automatic Cc');
        }
        if ('auto_bcc_addresses' in updates) {
          updates.auto_bcc_addresses = normalizeAddressList(updates.auto_bcc_addresses, 'Automatic Bcc');
        }
      } catch (err) {
        if (err instanceof ValidationError) return c.json({ error: err.message }, 400);
        throw err;
      }
      if (Array.isArray(updates.auto_cc_addresses) && Array.isArray(updates.auto_bcc_addresses)) {
        // In both lists: refused rather than guessed, it was meant either to be seen (Cc) or hidden (Bcc).
        const bcc = new Set((updates.auto_bcc_addresses as string[]).map((a) => a.toLowerCase()));
        const shared = (updates.auto_cc_addresses as string[]).find((a) => bcc.has(a.toLowerCase()));
        if (shared) {
          return c.json(
            { error: `${JSON.stringify(shared)} cannot be in both Automatic Cc and Automatic Bcc` },
            400,
          );
        }
      }

      // The stored column is ours: a client writes `notifications`, or the switch of the older apps.
      delete updates.notification_places;
      if (updates.notifications !== undefined) {
        updates.notifications_muted = updates.notifications === 'none';
        // Muted, the place is kept for whoever reads the row; unmuted again, the client says where.
        if (updates.notifications !== 'none') updates.notification_places = updates.notifications;
      } else if (updates.notifications_muted === false && owned.notifications_muted) {
        // An app that knows only on and off turns it on: it means here too.
        updates.notification_places = 'all';
      }

      const patch: Record<string, unknown> = {};
      for (const key of WRITABLE) {
        if (!(key in updates)) continue;
        const v = updates[key];
        patch[key] =
          key === 'auth_pass' || key === 'smtp_auth_pass'
            ? v
              ? seal(v as string)
              : key === 'smtp_auth_pass'
                ? null
                : v
            : key === 'smtp_auth_user'
              ? v || null
              : key === 'include_in_unified_inbox' || key === 'notifications_muted'
                ? !!v
                : v;
      }
      if (Object.keys(patch).length === 0) return c.json({ error: 'No valid fields to update' }, 400);

      if (RECONNECT_ON.some((k) => k in patch)) {
        const rate = acc.rateLimiter.consume(`account-edit:${userId}`, CONNECTION_EDITS_PER_MINUTE, 60_000);
        if (rate.limited) {
          c.header('Retry-After', String(Math.max(1, Math.ceil(rate.resetMs / 1000))));
          return c.json({ error: 'Too many changes of connection settings, try again in a minute' }, 429);
        }
      }
      if (patch.auth_pass) {
        const server =
          owned.protocol === 'jmap'
            ? jmapServer((await store.jmapSettings(owned.id))?.sessionUrl, owned.email_address)
            : ((patch.imap_host as string | null | undefined) ?? owned.imap_host);
        const login =
          (patch.auth_user as string | null | undefined) || owned.auth_user || owned.email_address;
        const busy = tooManyLogins(c, server, login);
        if (busy) return busy;
      }

      const updated = await store.update(userId, params.id, patch as AccountPatch);
      if (!updated) return notFound(c);
      // The engine caches the categorization switch per account: the next sync must see the new one.
      if ('categorization_enabled' in patch) engine.invalidateCategories(userId);

      // After the answer is built, fire and forget, one chain at a time per account so a quick double
      // toggle cannot run two overlapping disconnect then connect chains.
      const disabling = 'enabled' in updates && !updates.enabled;
      const reconnects =
        !disabling &&
        RECONNECT_ON.some((k) => k in updates) &&
        (updated.protocol === 'imap' || updated.protocol === 'jmap') &&
        updated.enabled;
      if (disabling) {
        serialized(updated.id, () => engine.stop(updated.id)).catch((err) =>
          log.warn({ err, accountId: updated.id }, 'disconnect after disable failed'),
        );
      } else if (reconnects) {
        const client = rateLimitAddress(clientIp(c));
        const accept = c.req.header('accept-language');
        serialized(updated.id, async () => {
          await engine.stop(updated.id);
          const fresh = await store.find(userId, updated.id);
          // `reconnect` also clears the connect backoff: a corrected password is tried now, not when an
          // auth failure's backoff ends.
          if (fresh?.enabled && (fresh.protocol === 'imap' || fresh.protocol === 'jmap')) {
            // Added with a wrong password, corrected now: no code went out yet.
            verifier.startInBackground(fresh, client, accept);
            await connect(fresh, 'reconnect');
          }
        }).catch((err) => log.warn({ err, accountId: updated.id }, 'reconnect after update failed'));
      }
      return c.json(await shown(updated), 200);
    },
    { onInvalid: (c, part, error) => (part === 'params' ? badId(c, part, error) : invalidUpdate(c, error)) },
  );

  api.route(
    remove,
    async (c, { params, query }) => {
      try {
        // An OAuth account's grant is read before the row goes, and revoked after (oauth/service.ts).
        const owned = await store.find(ownerId(c), params.id);
        if (!owned) return notFound(c);
        const revoke = owned.oauth_provider
          ? await deps.oauth?.prepareRevoke(owned.id).catch((err) => {
              log.warn({ err, accountId: owned.id }, 'OAuth grant not read before delete');
              return null;
            })
          : null;
        const stop = query.serverFilters === 'off';
        const replies = stop && (await repliesOnServer(deps.db, owned.id).catch(() => false));
        // The row goes first (messages and folders with it); the slow logout must not block the answer.
        if (!(await store.delete(ownerId(c), params.id))) return notFound(c);
        if (revoke) void revoke();
        engine
          .stop(params.id)
          .catch((err) => log.warn({ err, accountId: params.id }, 'disconnect after delete failed'));
        if (!stop) return c.json({ ok: true as const }, 200);
        // The account is gone already: a mail server that does not answer only leaves its filters running.
        const serverFilters = await stopServerFilters(
          { sieve: appSieve(deps), log },
          owned,
          replies,
          STOP_FILTERS_WAIT_MS,
        );
        return c.json({ ok: true as const, serverFilters }, 200);
      } catch (err) {
        log.error({ err }, 'account delete failed');
        return c.json({ error: 'Failed to delete account' }, 500);
      }
    },
    { onInvalid: badId },
  );

  api.route(
    reconnect,
    async (c, { params, query }) => {
      const rate = acc.rateLimiter.consume(`reconnect:${ownerId(c)}`, RECONNECTS_PER_MINUTE, 60_000);
      if (rate.limited) {
        c.header('Retry-After', String(Math.max(1, Math.ceil(rate.resetMs / 1000))));
        return c.json({ error: 'Too many reconnect requests, try again in a minute' }, 429);
      }
      const account = await store.find(ownerId(c), params.id);
      if (!account) return notFound(c);
      const id = account.id;
      if (syncStatusOf(engine.health(id), null).last_error_reason === 'auth_refused') {
        // The refused password again: the same count as typing it.
        const busy = tooManyLogins(c, account.imap_host, account.auth_user || account.email_address);
        if (busy) return busy;
      }
      const { waitMs, pollMs } = acc.reconnect;
      // An explicit reconnect means try now. With `wait`, the old error is forgotten when the attempt begins:
      // "a connect is already running" must read as still connecting, not as the previous failure.
      const attempt = reconnects.request(id, { forgetError: Boolean(query.wait) }, async (a) => {
        if (a.forgetError) await store.setSyncError(id, null, null);
        a.began = true;
        await serialized(id, () => connect(account, 'reconnect'));
        // The engine joins a connect already under way and returns at once (#132): the attempt lasts until
        // that connect logs in or fails, so a second reconnect queues behind it instead of joining it too.
        const until = Date.now() + waitMs;
        while (Date.now() < until) {
          const health = engine.health(id);
          if (health.connected || health.lastError) return;
          await sleep(pollMs);
        }
      });
      if (!query.wait) return c.json({ ok: true as const }, 200);

      // The login is what counts: the first folder and INBOX sync can take longer than the wait. Until the
      // attempt begins (queued behind another), the health is the previous connection's.
      const until = Date.now() + waitMs;
      let over = false;
      void attempt.settled.then(() => {
        over = true;
      });
      let outcome: 'connected' | 'failed' | 'timeout' = 'timeout';
      for (;;) {
        if (attempt.failure) {
          outcome = 'failed';
          break;
        }
        if (attempt.began) {
          const health = engine.health(id);
          if (health.connected) {
            outcome = 'connected';
            break;
          }
          if (health.lastError || (await store.find(ownerId(c), id))?.sync_error) {
            outcome = 'failed';
            break;
          }
        }
        const left = until - Date.now();
        if (left <= 0) break;
        const nap = sleep(Math.min(pollMs, left));
        await (over ? nap : Promise.race([attempt.settled, nap]));
      }
      if (outcome === 'connected')
        return c.json({ ok: true as const, connection: 'connected' as const }, 200);
      if (outcome === 'timeout') return c.json({ ok: true as const, connection: 'connecting' as const }, 200);
      const failure = attempt.failure;

      const row = await store.find(ownerId(c), id);
      const error =
        row?.sync_error ??
        engine.health(id).lastError ??
        (failure ? String((failure as Error).message ?? failure) : null);
      if (!error) return c.json({ ok: true as const, connection: 'connecting' as const }, 200);
      return c.json(
        {
          ok: true as const,
          connection: 'failed' as const,
          code: row?.sync_error_code || 'connection',
          error,
        },
        200,
      );
    },
    { onInvalid: badId },
  );

  api.route(
    listAliases,
    async (c, { params }) => {
      if (!(await store.find(ownerId(c), params.id))) return notFound(c);
      return c.json((await store.aliasesOf([params.id])).map(publicAlias), 200);
    },
    { onInvalid: badId },
  );

  api.route(
    createAlias,
    async (c, { params, body }) => {
      if ([body.name, body.email, body.reply_to].some(hasHeaderInjectionChars)) {
        return c.json({ error: 'Fields cannot contain control characters' }, 400);
      }
      const userId = ownerId(c);
      if (!(await store.find(userId, params.id))) return notFound(c);
      let alias = await store.insertAlias(params.id, {
        name: body.name,
        email: body.email,
        reply_to: body.reply_to || null,
        signature: clean(body.signature),
      });
      if (alias.signature && nameOf(body.name, body.email).length <= SIGNATURE_NAME_MAX) {
        try {
          const entry = await store.adoptSignature(
            userId,
            { accountId: params.id, aliasId: alias.id },
            { name: nameOf(body.name, body.email), html: alias.signature },
          );
          if (entry) alias = { ...alias, signature_id: entry.id, signature: entry.html || null };
        } catch (err) {
          log.warn(
            { err, accountId: params.id, aliasId: alias.id },
            'could not add the alias signature to the library',
          );
        }
      }
      return c.json(publicAlias(alias), 200);
    },
    { onInvalid: (c, part, error) => (part === 'params' ? badId(c, part, error) : invalidAlias(c, error)) },
  );

  api.route(
    updateAlias,
    async (c, { params, body }) => {
      if ([body.name, body.email, body.reply_to].some(hasHeaderInjectionChars)) {
        return c.json({ error: 'Fields cannot contain control characters' }, 400);
      }
      const alias = await store.findAlias(ownerId(c), params.id, params.aliasId);
      if (!alias) return c.json({ error: 'Alias not found' }, 404);
      if (body.signature !== undefined && clean(body.signature) !== clean(alias.signature)) {
        return c.json(SIGNATURE_MOVED, 409);
      }
      const updated = await store.updateAlias(params.aliasId, {
        name: body.name,
        email: body.email,
        reply_to: body.reply_to || null,
      });
      if (!updated) return c.json({ error: 'Alias not found' }, 404);
      return c.json(publicAlias(updated), 200);
    },
    { onInvalid: (c, part, error) => (part === 'params' ? badId(c, part, error) : invalidAlias(c, error)) },
  );

  api.route(
    deleteAlias,
    async (c, { params }) => {
      const alias = await store.findAlias(ownerId(c), params.id, params.aliasId);
      if (!alias) return c.json({ error: 'Alias not found' }, 404);
      await store.deleteAlias(params.aliasId);
      return c.json({ ok: true as const }, 200);
    },
    { onInvalid: badId },
  );

  api.route(
    reindex,
    async (c, { params }) => {
      try {
        const account = await store.find(ownerId(c), params.id);
        if (!account?.enabled || (account.protocol !== 'imap' && account.protocol !== 'jmap'))
          return notFound(c);
        // The engine also starts a reindex by itself, for a new account (#122): that one counts too.
        const alreadyRunning = reindexing.has(account.id) || engine.reindexRunning(account.id);
        if (!alreadyRunning) {
          reindexing.add(account.id);
          void (async () => {
            try {
              await engine.reindex(account.id);
            } catch (err) {
              log.warn({ err, accountId: account.id }, 'reindex failed');
            } finally {
              reindexing.delete(account.id);
            }
          })();
        }
        return c.json({ ok: true as const, alreadyRunning }, 200);
      } catch (err) {
        log.error({ err }, 'starting reindex failed');
        return c.json({ error: 'Failed to start reindex' }, 500);
      }
    },
    { onInvalid: badId },
  );

  api.route(
    updateNotificationFolders,
    async (c, { params, body }) => {
      // Order kept, repeats dropped: the list is a set of paths.
      const folders = [...new Set(body.folders)];
      const updated = await store.update(ownerId(c), params.id, { notification_folders: folders });
      if (!updated) return notFound(c);
      return c.json(await shown(updated), 200);
    },
    {
      onInvalid: (c, part, error) =>
        part === 'params' ? badId(c, part, error) : c.json({ error: 'Invalid folders' }, 400),
    },
  );

  api.route(
    testConnection,
    async (c, { body }) => {
      const userId = ownerId(c);
      const rate = acc.rateLimiter.consume(`account-test:${userId}`, TESTS_PER_MINUTE, 60_000);
      if (rate.limited) {
        c.header('Retry-After', String(Math.ceil(rate.resetMs / 1000)));
        return c.json({ error: 'Too many connection tests, try again in a minute' }, 429);
      }
      let stored: AccountRow | null = null;
      if (body.accountId) {
        stored = await store.find(userId, body.accountId);
        if (!stored) return notFound(c);
        if (stored.oauth_provider) {
          return c.json({ error: 'This account signs in with OAuth: use Reconnect to test it' }, 400);
        }
        // An account of another protocol is never tested as IMAP (its imap_host, if any, is not its server).
        const refused = protocolRefusal(stored.protocol);
        if (refused) return c.json({ error: refused }, 400);
      }
      const protocol = stored ? stored.protocol : (body.protocol ?? 'imap');
      if (protocol === 'jmap') {
        const saved = stored ? await store.jmapSettings(stored.id) : null;
        const typed = body.jmap_session_url?.trim() || null;
        const url = typed ?? saved?.sessionUrl ?? null;
        let kept: { user: string | null; secret: string; host: string | null } | undefined;
        if (stored && !body.auth_pass && !body.jmap_token) {
          // The stored secret only goes to the host the account already uses (as for IMAP).
          if (typed && hostOf(typed) !== hostOf(saved?.sessionUrl ?? null)) {
            return c.json(passwordNeeded('imap'), 400);
          }
          const secret = stored.auth_pass ? decrypt(stored.auth_pass, acc.encryptionKey) : null;
          if (secret) kept = { user: stored.auth_user, secret, host: hostOf(saved?.sessionUrl ?? null) };
        }
        const address = body.email_address ?? stored?.email_address ?? '';
        const busy = kept ? null : tooManyLogins(c, jmapServer(url, address), body.auth_user || address);
        if (busy) return busy;
        const found = await probeJmap(
          { ...body, email_address: address },
          { url, ...(kept ? { stored: kept } : {}) },
        );
        if ('error' in found) return c.json({ error: found.error }, 400);
        return c.json(
          { ok: true as const, protocol: 'jmap' as const, jmap: found.probe, session_url: found.sessionUrl },
          200,
        );
      }
      const has = (k: keyof typeof body) => Object.hasOwn(body, k);
      const imapHost = (has('imap_host') ? body.imap_host : stored?.imap_host)?.trim() || null;
      if (!imapHost) return c.json({ error: 'IMAP host required' }, 400);
      const smtpHost = (has('smtp_host') ? body.smtp_host : stored?.smtp_host)?.trim() || null;
      if (stored) {
        // A saved password is never sent where the account does not already send it (as accounts.update).
        const changes: Record<string, unknown> = { ...body };
        // Without an SMTP server only IMAP is tested: nothing of SMTP is sent anywhere.
        if (!smtpHost)
          for (const f of ['smtp_host', 'smtp_port', 'smtp_tls', 'smtp_auth_user', 'smtp_auth_pass'])
            delete changes[f];
        const missing = passwordMissingForChange(stored, changes);
        if (missing) return c.json(passwordNeeded(missing), 400);
      }
      const email = (body.email_address ?? stored?.email_address ?? '').trim();
      const imapUser = (has('auth_user') ? body.auth_user : stored?.auth_user) || email;
      const smtpUser = (has('smtp_auth_user') ? body.smtp_auth_user : stored?.smtp_auth_user) || imapUser;
      if ([email, imapUser, smtpUser].some((v) => hasHeaderInjectionChars(v))) {
        return c.json({ error: 'Name and email address cannot contain control characters' }, 400);
      }
      const open = (v: string | null | undefined) => (v ? decrypt(v, acc.encryptionKey) || null : null);
      const imapPass = body.auth_pass || open(stored?.auth_pass);
      if (!imapPass) return c.json({ error: 'Password required' }, 400);
      const ownSmtpPass = has('smtp_auth_pass') ? body.smtp_auth_pass || null : open(stored?.smtp_auth_pass);

      const settings = await policy.get();
      const imapPort = Number(body.imap_port ?? stored?.imap_port ?? 993);
      const smtpPort = Number(body.smtp_port ?? stored?.smtp_port ?? 587);
      const imapError = await checkServer('IMAP', imapHost, imapPort, settings);
      if (imapError) return c.json({ error: imapError }, 400);
      if (smtpHost) {
        const smtpError = await checkServer('SMTP', smtpHost, smtpPort, settings);
        if (smtpError) return c.json({ error: smtpError }, 400);
      }
      const skipTlsVerify = body.imap_skip_tls_verify ?? stored?.imap_skip_tls_verify ?? false;
      if (body.imap_skip_tls_verify === true && !stored?.imap_skip_tls_verify && !settings.allowInsecureTls) {
        return c.json({ error: INSECURE_TLS_REFUSED }, 400);
      }
      const busy =
        (body.auth_pass ? tooManyLogins(c, imapHost, imapUser) : null) ??
        (body.smtp_auth_pass && smtpHost ? tooManyLogins(c, smtpHost, smtpUser) : null);
      if (busy) return busy;

      const budget = acc.testTimeoutMs;
      const guarded = async (
        label: 'IMAP' | 'SMTP',
        run: () => Promise<ProbeResult>,
      ): Promise<ProbeResult> => {
        const unknown: ProbeResult = {
          ok: false,
          code: 'connection',
          error: `${label}: the connection test failed`,
        };
        let timer: ReturnType<typeof setTimeout> | undefined;
        const late = new Promise<ProbeResult>((resolve) => {
          timer = setTimeout(
            () =>
              resolve({
                ok: false,
                code: 'connection',
                error: `${label} connection timed out after ${Math.round(budget / 1000)}s`,
              }),
            budget + 1_000,
          );
        });
        try {
          return await Promise.race([
            run().catch((err: unknown) => {
              // Only the error class and the host: the message of a library error is not trusted to be clean.
              log.warn(
                { errName: err instanceof Error ? err.name : typeof err, label },
                'account connection test crashed',
              );
              return unknown;
            }),
            late,
          ]);
        } finally {
          clearTimeout(timer);
        }
      };
      const [imap, smtp] = await Promise.all([
        guarded('IMAP', () =>
          acc.prober.imap(
            {
              host: imapHost,
              port: imapPort,
              secure: imapPort % 1000 === 993,
              user: imapUser,
              pass: imapPass,
              skipTlsVerify,
              email,
            },
            settings,
            budget,
          ),
        ),
        smtpHost
          ? guarded('SMTP', () =>
              acc.prober.smtp(
                {
                  host: smtpHost,
                  port: smtpPort,
                  tls: body.smtp_tls ?? stored?.smtp_tls ?? 'STARTTLS',
                  user: smtpUser,
                  pass: ownSmtpPass || imapPass,
                  skipTlsVerify,
                  email,
                },
                settings,
                budget,
              ),
            )
          : Promise.resolve(null),
      ]);
      return c.json({ ok: true as const, imap, smtp }, 200);
    },
    {
      onInvalid: (c, _part, error) =>
        c.json(
          {
            error:
              `Invalid body: ${error.issues[0]?.path.join('.') || ''} ${error.issues[0]?.message}`.trim(),
          },
          400,
        ),
    },
  );

  api.route(
    setSynced,
    async (c, { params, body }) => {
      const result = await setSyncedFolders(deps.db, ownerId(c), params.id, body.paths);
      if (!result.ok) {
        return 'notFound' in result
          ? notFound(c)
          : c.json({ error: `Unknown folder: ${result.unknown}` }, 400);
      }
      // Saved: the engine takes it now. If it cannot, the choice still holds from the account's next start.
      const reload = (engine as typeof engine & EngineExtras).reloadSyncSelection;
      if (typeof reload === 'function') {
        await reload.call(engine, params.id).catch((err: unknown) => {
          log.warn({ err, accountId: params.id }, 'engine did not take the new folder sync selection');
        });
      }
      return c.json({ ok: true as const }, 200);
    },
    {
      onInvalid: (c, part, error) =>
        part === 'params'
          ? badId(c, part, error)
          : c.json({ error: 'paths must be a list of 1 to 2000 folder paths' }, 400),
    },
  );

  // ── Address verification (specs/api/accounts.md#address-verification) ──
  // The code goes through the system email only: the account's own SMTP server is the user's choice and
  // would see the code, which would prove nothing. Every write to a pending code is conditional on the code
  // read (a try is taken before the comparison), so parallel requests cannot get past MAX_ATTEMPTS.

  const verifyKey = verificationKey(acc.encryptionKey);

  api.route(
    sendVerification,
    async (c, { params }) => {
      const account = await store.find(ownerId(c), params.id);
      if (!account) return notFound(c);
      const sent = await verifier.send(
        account,
        rateLimitAddress(clientIp(c)),
        c.req.header('accept-language'),
      );
      if (sent.ok) return c.json({ sent: true as const, expires_at: sent.expiresAt.toISOString() }, 200);
      switch (sent.reason) {
        case 'invalid_address':
          return c.json({ error: 'This account has no valid address', code: sent.reason }, 400);
        case 'already_verified':
          return c.json({ error: 'This address is already verified', code: sent.reason }, 409);
        case 'verification_rate_limited':
          c.header('Retry-After', String(Math.max(1, Math.ceil(sent.retryMs / 1000))));
          return c.json(
            { error: 'Too many codes sent; wait before asking for another', code: sent.reason },
            429,
          );
        case 'system_email_unavailable':
          return c.json(
            {
              error: 'Address verification needs the system email, which is not set up',
              code: sent.reason,
            },
            503,
          );
        default:
          return c.json({ error: 'The code could not be sent', code: sent.reason }, 502);
      }
    },
    { onInvalid: badId },
  );

  api.route(
    confirmVerification,
    async (c, { params, body }) => {
      const account = await store.find(ownerId(c), params.id);
      if (!account) return notFound(c);
      const proven = async () =>
        provesAddress((await store.addressVerifications([account.id]))[0], account.email_address);
      const [row] = await store.addressVerifications([account.id]);
      if (provesAddress(row, account.email_address)) return c.json({ verified: true as const }, 200);
      const notPending = () =>
        c.json(
          { error: 'No code is pending for this address; send a new one', code: 'verification_not_pending' },
          409,
        );
      const tooMany = () =>
        c.json({ error: 'Too many wrong codes; send a new one', code: 'verification_attempts' }, 429);
      const pending = row?.code_hash;
      if (
        !row ||
        !pending ||
        row.account_email !== account.email_address ||
        row.address !== normalizeAddress(account.email_address)
      ) {
        return notPending();
      }
      // One try taken atomically before comparing: no try left (or the code changed or expired) ends here.
      const now = new Date();
      const attempts = await store.consumeVerificationAttempt(account.id, pending, MAX_ATTEMPTS, now);
      if (attempts === null) {
        if (await proven()) return c.json({ verified: true as const }, 200);
        const [after] = await store.addressVerifications([account.id]);
        if (after?.code_hash === pending && after.attempts >= MAX_ATTEMPTS) {
          await store.dropVerificationCode(account.id, pending);
          return tooMany();
        }
        return notPending();
      }
      if (sameHash(codeHash(verifyKey, account.id, row.address, cleanCode(body.code)), pending)) {
        if (await store.markAddressVerified(account.id, pending, now)) {
          // Calendar shares made to this address while nobody proved it are this user's now (pending).
          await addressProved(deps, account.id, row.address).catch((err: unknown) => {
            log.warn({ err, accountId: account.id }, 'calendar shares not bound after an address proof');
          });
          return c.json({ verified: true as const }, 200);
        }
        return (await proven()) ? c.json({ verified: true as const }, 200) : notPending();
      }
      if (attempts >= MAX_ATTEMPTS) {
        await store.dropVerificationCode(account.id, pending);
        return tooMany();
      }
      return c.json(
        {
          error: 'This code is not the right one',
          code: 'verification_code_invalid',
          attempts_left: MAX_ATTEMPTS - attempts,
        },
        400,
      );
    },
    {
      onInvalid: (c, part, error) =>
        part === 'params'
          ? badId(c, part, error)
          : c.json({ error: `Invalid body: ${error.issues[0]?.message}` }, 400),
    },
  );

  // One run at a time: it walks every account of the instance.
  let verifyAllRunning = false;
  api.route(
    byId(adminRoutes)['admin.verifyAllAddresses'],
    async (c) => {
      if (verifyAllRunning)
        return c.json({ error: 'A run is already going', code: 'verification_run_active' }, 409);
      try {
        await deps.auth.mailer.verify();
      } catch (err) {
        if (err instanceof SystemEmailNotConfigured || err instanceof SmtpDisabledError) {
          return c.json({ error: 'The system email is not set up', code: 'system_email_unavailable' }, 503);
        }
        // A server that refuses the test may still send: go on, the sends report their own errors.
      }
      const rows = await deps.db
        .selectFrom('email_accounts')
        .select(['id', 'user_id'])
        .where('protocol', '=', 'imap')
        .where('enabled', 'is not', false)
        .orderBy('created_at')
        .execute();
      verifyAllRunning = true;
      const run = (async () => {
        let verified = 0;
        let skipped = 0;
        for (const r of rows) {
          try {
            const account = await store.find(r.user_id, r.id);
            const address = account && normalizeAddress(account.email_address);
            if (!account || !address) {
              skipped++;
              continue;
            }
            const [previous] = await store.addressVerifications([account.id]);
            if (provesAddress(previous, account.email_address)) {
              skipped++;
              continue;
            }
            const { read } = await verifier.deliver(account, address);
            if (await read) verified++;
          } catch (err) {
            log.warn({ err, accountId: r.id }, 'address auto-verification failed');
          }
        }
        log.info({ total: rows.length, verified, skipped }, 'verify-all-addresses finished');
      })().finally(() => {
        verifyAllRunning = false;
      });
      acc.autoVerify.track?.(run);
      return c.json({ started: true as const, accounts: rows.length }, 200);
    },
    { guard: 'admin' },
  );

  async function invalidUpdate(c: Context<AppEnv>, error: z.ZodError) {
    const port = await portMessage(c, error);
    if (port) return c.json({ error: port }, 400);
    // The automatic Cc/Bcc lists keep their labelled messages (accounts.md, automatic Cc and Bcc).
    for (const issue of error.issues) {
      const [key, index] = issue.path;
      const label =
        key === 'auto_cc_addresses' ? 'Automatic Cc' : key === 'auto_bcc_addresses' ? 'Automatic Bcc' : null;
      if (!label) continue;
      const message =
        typeof index === 'number'
          ? `${label}: entry ${index + 1} is not a string`
          : `${label} must be a list of email addresses`;
      return c.json({ error: message }, 400);
    }
    const message = bodyMessage(
      { signature_enabled: 'signature_enabled must be a boolean', icon: 'icon must be a string' },
      error,
    );
    return c.json({ error: message ?? `Invalid body: ${error.issues[0]?.message}` }, 400);
  }
  function invalidAlias(c: Context<AppEnv>, error: z.ZodError) {
    const message = bodyMessage({ name: 'Name and email required', email: 'Name and email required' }, error);
    return c.json({ error: message ?? `Invalid body: ${error.issues[0]?.message}` }, 400);
  }
};

const WRITABLE = [
  'name',
  'sender_name',
  'color',
  'icon',
  'enabled',
  'include_in_unified_inbox',
  'notifications_muted',
  'notification_places',
  'auth_user',
  'auth_pass',
  'sort_order',
  'imap_host',
  'imap_port',
  'imap_tls',
  'imap_skip_tls_verify',
  'smtp_host',
  'smtp_port',
  'smtp_tls',
  'smtp_auth_user',
  'smtp_auth_pass',
  'folder_mappings',
  'signature_enabled',
  'categorization_enabled',
  'auto_cc_addresses',
  'auto_bcc_addresses',
] as const;

/** Edits that change what the connection logs in to; SMTP-only and cosmetic edits do not reconnect. */
const RECONNECT_ON = [
  'enabled',
  'auth_user',
  'auth_pass',
  'imap_host',
  'imap_port',
  'imap_tls',
  'imap_skip_tls_verify',
];
