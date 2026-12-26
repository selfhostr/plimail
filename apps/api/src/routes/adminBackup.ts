// Admin backup and restore (specs/api/admin.md#adminbackupreauth .. #adminbackuprestore). Admin only, after
// a fresh confirmation of the admin's identity (5 minutes, this session only). One job at a time: a flag in
// this process answers at once, and the PostgreSQL advisory lock taken in each job's transaction holds
// across processes. Nothing here logs or stores a passphrase or a secret.
import { randomBytes } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { adminRoutes, BACKUP_PASSPHRASE_MIN } from '@plimail/contract';
import { smtpDisabled } from '@plimail/smtp';
import { sql } from 'kysely';
import { ADMIN_CONFIRMATION_MS, adminConfirmedUntil, confirmIdentity } from '../auth/adminConfirmation.ts';
import { logAuthEvent } from '../auth/events.ts';
import { clientIp, reauthAttempt, tooMany } from '../auth/http.ts';
import { SECOND_FACTOR_LIMIT } from '../auth/limits.ts';
import { mfaRequiredOf } from '../auth/mfaPolicy.ts';
import { newMeans } from '../auth/newMeans.ts';
import { verifyPassword } from '../auth/password.ts';
import { markReauthenticated } from '../auth/sessionEpoch.ts';
import { readSettings } from '../auth/settings.ts';
import { decryptTotpSecret, normalizeCode, useTotpCode } from '../auth/totp.ts';
import { background } from '../background.ts';
import { BackupFileError, overLimitText, overRestoreLimit, restoreLimits } from '../backup/archive.ts';
import { chatFilesSize } from '../backup/chat.ts';
import { DEFAULT_KDF_LOG_N } from '../backup/crypto.ts';
import { BackupJobBusy, backupFilename, buildBackup, ChatFilesTooLarge } from '../backup/export.ts';
import {
  executeRestore,
  instanceState,
  openBackup,
  PlanChanged,
  planRestore,
  restoredAdmin,
} from '../backup/restore.ts';
import {
  dropStaged,
  isDiskFull,
  keepStaged,
  pruneStaged,
  readStaged,
  type StagedFile,
  StageWriter,
} from '../backup/stage.ts';
import { columnTypes, unclassified } from '../backup/tables.ts';
import { STALL_MS, UploadStalledError } from '../chat/fileTransfer.ts';
import { BACKUP_MAX_BYTES_DEFAULT } from '../config.ts';
import { pullStream } from '../mail/partStream.ts';
import { liftRequestTime } from '../requestTime.ts';
import type { Api, RouteOptions } from '../route.ts';
import { cutBot } from './chatBots.ts';
import { byId, type Ctx } from './helpers.ts';

const ADMIN: RouteOptions = { guard: 'admin' };

/** How long a confirmation of the admin's identity opens backups and restores. */
export const BACKUP_CONFIRMATION_MS = ADMIN_CONFIRMATION_MS;
/** How long the download link of a prepared backup works (once). */
export const BACKUP_TOKEN_MS = 10 * 60 * 1000;

const MEANS_TOO_NEW =
  'This was changed less than an hour ago and cannot confirm your identity yet. Use an older passkey, or wait.';
const NEEDS_CONFIRMATION = {
  error: 'Confirm it is you before a backup or a restore.',
  code: 'reauth_required',
};
const JOB_RUNNING = {
  error: 'A backup or a restore is already running. Try again when it has finished.',
  code: 'job_running',
};

const DISK_FULL = {
  error:
    'The disk of the database is full; nothing was changed. A backup needs free room there while it is made or restored, up to three times its size: free some, or make it without the files of the team chat.',
  code: 'disk_full',
};

type Prepared = { token: string; userId: string; expiresAt: number; file: StagedFile; filename: string };
type ReauthKind = 'password' | 'totp' | 'totpSetup' | 'oidc';
type ReauthUser = {
  id: string;
  username: string;
  password_hash: string | null;
  totp_enabled: boolean;
  totp_secret: string | null;
};

export function registerAdminBackupRoutes(api: Api): void {
  const R = byId(adminRoutes);
  const { deps } = api;
  const now = () => deps.auth.now();
  let job: 'export' | 'restore' | null = null;
  // One prepared archive at a time: a new prepare drops the one before.
  let prepared: Prepared | null = null;
  /** The files of this process, each with what stops saying it is wanted. */
  const kept = new Map<string, () => void>();
  const keep = (id: string) => kept.set(id, keepStaged(deps.db, id));
  const drop = (id: string) => {
    kept.get(id)?.();
    kept.delete(id);
    return background(
      dropStaged(deps.db, id).catch((err) => deps.log.warn({ err }, 'a backup file was not deleted')),
    );
  };
  const forget = (p: Prepared | null) => {
    if (!p || prepared !== p) return;
    prepared = null;
    void drop(p.file.id);
  };

  const confirmedUntil = (c: Ctx): number | null => adminConfirmedUntil(c, now());

  const reauthUser = (userId: string) =>
    deps.db
      .selectFrom('users')
      .select(['id', 'username', 'password_hash', 'totp_enabled', 'totp_secret'])
      .where('id', '=', userId)
      .executeTakeFirst() as Promise<ReauthUser | undefined>;

  /** What confirms this user. `newUntil`: it was set less than an hour ago and confirms nothing until then. */
  const reauthFor = async (user: ReauthUser): Promise<{ reauth: ReauthKind; newUntil: number | null }> => {
    const reauth = await kindFor(user);
    if (reauth !== 'totp' && reauth !== 'password') return { reauth, newUntil: null };
    const recent = await newMeans(deps.db, user.id, now());
    // Until a new authenticator counts, the older password does, as it did before.
    if (reauth === 'totp' && recent.totp && !recent.password) return { reauth: 'password', newUntil: null };
    return { reauth, newUntil: recent[reauth] };
  };

  const kindFor = async (user: ReauthUser): Promise<ReauthKind> => {
    const s = await readSettings(deps.db, ['internal_auth_disabled', 'mfa_enforcement']);
    if (!user.password_hash || s.internal_auth_disabled === 'true') return 'oidc';
    if (user.totp_enabled) return 'totp';
    if (await mfaRequiredOf(deps.db, user.id, s)) return 'totpSetup';
    return 'password';
  };

  const maxRestoreBytes = () => deps.config.backupMaxBytes ?? BACKUP_MAX_BYTES_DEFAULT;

  /** A schema table or column with no backup decision: no backup until a migration's author makes one. */
  const unclassifiedNow = async () => unclassified(await columnTypes(deps.db));

  api.route(
    R['admin.backupReauth'],
    async (c) => {
      const user = await reauthUser(c.get('userId'));
      if (!user) return c.json({ error: 'Not authenticated' }, 401);
      const until = confirmedUntil(c);
      const { reauth, newUntil } = await reauthFor(user);
      return c.json({
        reauth,
        ...(newUntil && { newUntil: new Date(newUntil).toISOString() }),
        confirmedUntil: until ? new Date(until).toISOString() : null,
      });
    },
    ADMIN,
  );

  api.route(
    R['admin.backupConfirm'],
    async (c, { body }) => {
      const user = await reauthUser(c.get('userId'));
      if (!user) return c.json({ error: 'Not authenticated' }, 401);
      const { reauth, newUntil } = await reauthFor(user);
      if (newUntil) return c.json({ error: MEANS_TOO_NEW, code: 'means_too_new', reauth }, 400);
      if (reauth === 'totp') {
        const limit = deps.auth.limiter.consume(
          `backup-totp:${user.id}`,
          SECOND_FACTOR_LIMIT.max,
          SECOND_FACTOR_LIMIT.windowMs,
        );
        if (limit.limited)
          return tooMany(c, limit.resetMs, { error: 'Too many attempts. Try again later.', reauth });
        const wrong = c.json({ error: 'Confirm with your current two-factor code', reauth }, 400);
        const code = normalizeCode(body.totpCode ?? '');
        const secret = decryptTotpSecret(user.totp_secret, deps.config.encryptionKey, deps.log);
        // A code confirms once, as at sign-in: its step is claimed for the user (auth/totp.ts).
        if (!code || !secret || !(await useTotpCode(deps.db, user.id, secret, code, now()))) return wrong;
        deps.auth.limiter.reset(`backup-totp:${user.id}`);
      } else if (reauth === 'password') {
        const attempt = reauthAttempt(c);
        if (attempt.limited)
          return tooMany(c, attempt.resetMs, { error: 'Too many attempts. Try again later.', reauth });
        const password = body.password;
        if (
          typeof password !== 'string' ||
          !password ||
          !(await verifyPassword(password, user.password_hash ?? ''))
        ) {
          void logAuthEvent(deps.db, deps.log, 'login_fail', {
            username: user.username,
            userId: user.id,
            ip: clientIp(c),
            success: false,
          });
          return c.json({ error: 'Incorrect password', reauth }, 400);
        }
        attempt.succeeded();
        markReauthenticated(c.get('session').data, now());
      } else if (reauth === 'totpSetup') {
        return c.json(
          {
            error: 'This server requires two-factor authentication. Set up an authenticator app first.',
            reauth,
          },
          400,
        );
      } else {
        return c.json({ error: 'Sign in with a password to back up or restore this server.', reauth }, 400);
      }
      const until = confirmIdentity(c, now());
      deps.log.info({ admin: user.username }, 'admin confirmed their identity');
      return c.json({ confirmedUntil: new Date(until).toISOString() });
    },
    ADMIN,
  );

  api.route(
    R['admin.backupCheck'],
    async (c) => {
      if (!confirmedUntil(c)) return c.json(NEEDS_CONFIRMATION, 403);
      if (job) return c.json(JOB_RUNNING, 409);
      const missing = await unclassifiedNow();
      if (missing.length) {
        return c.json(
          { error: `Tables not classified for backup: ${missing.join(', ')}`, code: 'unclassified' },
          500,
        );
      }
      const [all, channels] = [await chatFilesSize(deps.db), await chatFilesSize(deps.db, false)];
      return c.json({
        ok: true as const,
        chatFiles: { count: all.files, bytes: all.bytes },
        channelFiles: { count: channels.files, bytes: channels.bytes },
        maxBytes: maxRestoreBytes(),
      });
    },
    ADMIN,
  );

  api.route(
    R['admin.backupPrepare'],
    async (c, { body }) => {
      if (!confirmedUntil(c)) return c.json(NEEDS_CONFIRMATION, 403);
      const includeSecrets = body.includeSecrets !== false;
      const passphrase = body.passphrase ?? '';
      if ([...passphrase].length < BACKUP_PASSPHRASE_MIN) {
        return c.json(
          {
            error: `Choose a passphrase of at least ${BACKUP_PASSPHRASE_MIN} characters: it encrypts the backup.`,
            code: 'weak_passphrase',
          },
          400,
        );
      }
      if (job) return c.json(JOB_RUNNING, 409);
      job = 'export';
      try {
        const missing = await unclassifiedNow();
        if (missing.length) {
          return c.json(
            { error: `Tables not classified for backup: ${missing.join(', ')}`, code: 'unclassified' },
            500,
          );
        }
        // The one before takes as much room in the database as the new one will.
        if (prepared) await drop(prepared.file.id);
        prepared = null;
        await pruneStaged(deps.db);
        const built = await buildBackup(deps.db, {
          encryptionKey: deps.config.encryptionKey,
          includeSecrets,
          includeChatFiles: body.includeChatFiles !== false,
          passphrase,
          appVersion: deps.system.version,
          log: deps.log,
          kdfLogN: deps.backup?.kdfLogN ?? DEFAULT_KDF_LOG_N,
          maxFileBytes: deps.backup?.maxFileBytes,
          now,
        });
        keep(built.file.id);
        // Said now, while the server is there to be configured, and not on the day of the restore.
        const over = overRestoreLimit(built.file.size, built.contentBytes, maxRestoreBytes());
        const warnings = over
          ? [{ code: 'over_restore_limit', message: overLimitText(over), over }, ...built.warnings]
          : built.warnings;
        const token = randomBytes(32).toString('base64url');
        const expiresAt = now() + BACKUP_TOKEN_MS;
        const filename = backupFilename(built.createdAt);
        prepared = { token, userId: c.get('userId'), expiresAt, file: built.file, filename };
        // Deleted once the link expires, unless it is on its way.
        const held = prepared;
        setTimeout(() => forget(held), BACKUP_TOKEN_MS).unref();
        const admin = c.get('session').data.username ?? null;
        void logAuthEvent(deps.db, deps.log, 'backup_export', {
          username: admin,
          userId: c.get('userId'),
          ip: clientIp(c),
          success: true,
        });
        deps.log.info(
          {
            admin,
            backupId: built.backupId,
            includeSecrets,
            counts: built.counts,
            chatFiles: body.includeChatFiles !== false,
            bytes: built.file.size,
          },
          'admin prepared a backup',
        );
        return c.json({
          token,
          expiresAt: new Date(expiresAt).toISOString(),
          filename,
          backupId: built.backupId,
          size: built.file.size,
          includesSecrets: includeSecrets,
          counts: built.counts,
          warnings,
        });
      } catch (err) {
        if (err instanceof BackupJobBusy) return c.json(JOB_RUNNING, 409);
        if (err instanceof ChatFilesTooLarge) {
          return c.json(
            {
              error:
                'With the files of the team chat this backup would be larger than a server can restore (2 GiB). Make it without them.',
              code: 'chat_files_too_large',
            },
            400,
          );
        }
        deps.log.error({ err }, 'backup failed');
        if (isDiskFull(err)) return c.json(DISK_FULL, 500);
        return c.json({ error: `The backup failed: ${(err as Error).message}`, code: 'backup_failed' }, 500);
      } finally {
        job = null;
      }
    },
    ADMIN,
  );

  api.route(
    R['admin.backupDownload'],
    async (c, { query }) => {
      // A plain navigation, which the CSRF header cannot guard: a page of another site must not start it.
      if (['cross-site', 'same-site'].includes(c.req.header('sec-fetch-site') ?? '')) {
        return c.json({ error: 'Start a backup from Plimail settings.' }, 403);
      }
      const p = prepared;
      if (!query.token) {
        return c.json(
          { error: 'Prepare the backup first (POST /api/admin/backup/prepare).', code: 'prepare_first' },
          404,
        );
      }
      if (!p || p.token !== query.token || p.userId !== c.get('userId') || p.expiresAt <= now()) {
        return c.json(
          {
            error: 'This download link expired or was used. Prepare the backup again.',
            code: 'token_unknown',
          },
          404,
        );
      }
      // On its way: the link is used, and nothing but the end of this answer deletes the file.
      prepared = null;
      const outgoing = (c.env as { outgoing?: ServerResponse } | undefined)?.outgoing;
      async function* slices() {
        try {
          yield* readStaged(deps.db, (p as Prepared).file);
        } finally {
          void drop((p as Prepared).file.id);
        }
      }
      // A client that takes nothing is cut off, as for a file of the chat. Its answer may never have been read at all.
      outgoing?.setTimeout(STALL_MS.download, () => outgoing.destroy());
      outgoing?.once('close', () => void drop(p.file.id));
      return c.body(pullStream(slices()), 200, {
        'Content-Type': 'application/gzip',
        'Content-Length': String(p.file.size),
        'Content-Disposition': `attachment; filename="${p.filename}"`,
        'Cache-Control': 'no-store',
      });
    },
    ADMIN,
  );

  api.route(
    R['admin.backupRestore'],
    async (c, { query }) => {
      if (!confirmedUntil(c)) return c.json(NEEDS_CONFIRMATION, 403);
      const mode = query.mode ?? 'replace';
      if (mode !== 'replace') {
        return c.json(
          { error: 'Only mode=replace is available in this version.', code: 'unsupported_mode' },
          400,
        );
      }
      if (!/^application\/(x-)?gzip\b/i.test(c.req.header('content-type') ?? '')) {
        return c.json({ error: 'Send the backup file as application/gzip.', code: 'unsupported_type' }, 415);
      }
      let passphrase: string | undefined;
      try {
        const header = c.req.header('x-backup-passphrase');
        passphrase = header ? decodeURIComponent(header) : undefined;
      } catch {
        return c.json(
          { error: 'X-Backup-Passphrase must be percent-encoded.', code: 'invalid_passphrase' },
          400,
        );
      }
      if (job) return c.json(JOB_RUNNING, 409);
      job = 'restore';
      let staged: string | null = null;
      try {
        const max = maxRestoreBytes();
        await pruneStaged(deps.db);
        const stage = new StageWriter(deps.db);
        staged = stage.id;
        keep(stage.id);
        // From here on it is an administrator who said who they are: their file may take the time it needs.
        liftRequestTime((c.env as { incoming?: IncomingMessage } | undefined)?.incoming);
        if (!(await receiveUpload(c.req.raw, max, stage))) {
          // A browser declares the size; an upload in pieces does not, and its size stays unknown.
          const over = overRestoreLimit(Number(c.req.header('content-length')) || 0, 0, max);
          return c.json(
            {
              error: over
                ? overLimitText(over)
                : `The backup file may be at most ${max} bytes (BACKUP_MAX_BYTES).`,
              code: 'too_large',
              maxBytes: max,
              ...(over ? { over } : {}),
            },
            413,
          );
        }
        const backup = await openBackup(deps.db, await stage.end(), passphrase, restoreLimits(max));
        const admin = { id: c.get('userId'), username: String(c.get('session').data.username ?? '') };
        const state = await instanceState(deps.db);
        const plan = planRestore(backup, state, admin, deps.system.version, !smtpDisabled());
        if (query.dryRun === '1' || query.dryRun === 'true') return c.json(plan);
        if (!query.planHash) {
          return c.json(
            { error: 'Run the dry run first and send its planHash.', code: 'plan_required' },
            400,
          );
        }
        if (query.planHash !== plan.planHash) {
          return c.json(
            {
              error: 'The file or this server changed since the dry run. Run it again.',
              code: 'plan_changed',
            },
            409,
          );
        }
        if (plan.needsWipeConfirm && !plan.alreadyRestored && query.confirm !== 'wipe') {
          return c.json(
            {
              error: 'Other users exist on this server: confirm with confirm=wipe to replace them.',
              code: 'wipe_required',
            },
            409,
          );
        }

        const lines: unknown[] = [];
        const previousUsers = state.users.map((u) => u.id);
        const { rows: previousBots } = await sql<{ id: string }>`SELECT id FROM chat_bots`.execute(deps.db);
        // The scheduled sender first (its sends in flight finish), then the mail connections.
        const quiet = !plan.alreadyRestored;
        if (quiet) {
          await deps.send.scheduler?.stop();
          for (const id of previousUsers) await deps.auth.mail.disconnectUser(id);
        }
        let result: Awaited<ReturnType<typeof executeRestore>>;
        try {
          const work = () =>
            executeRestore(deps.db, backup, {
              encryptionKey: deps.config.encryptionKey,
              planHash: plan.planHash,
              onProgress: (kind, rows) => lines.push({ kind, rows }),
              now,
            });
          result = await (deps.sessionsReplacing?.during(work) ?? work());
        } catch (err) {
          if (quiet) {
            deps.send.scheduler?.start();
            for (const id of previousUsers) deps.auth.mail.connectUser(id);
          }
          throw err;
        }
        if (quiet) {
          // The sockets of every previous user close with their sessions, the restoring admin's included: the browser
          // that restores shows nothing but the restore until it has its new session (apps/web/src/app/restoring.ts).
          for (const id of previousUsers) deps.hub.closeUser(id);
          // Their long polls end: one that is still a bot here starts again by itself, with the token it has.
          for (const { id } of previousBots) await cutBot(deps, id);
          // The restored tables decide who may be in a voice room.
          void deps.rooms?.recheck().catch((err) => deps.log.warn({ err }, 'voice rooms not checked'));
          deps.mailAccounts.policy.invalidate();
          deps.send.scheduler?.start();
          for (const u of backup.records.get('user') ?? []) deps.auth.mail.connectUser(String(u.id));
        }

        // Every other session ended with its user row; the restoring admin moves to the backup's admin of
        // the same name, or is signed out.
        const session = c.get('session');
        const kept = restoredAdmin(backup, admin.username);
        if (kept && !result.alreadyRestored) {
          session.regenerate();
          session.data.userId = String(kept.id);
          session.data.username = String(kept.username);
          session.data.isAdmin = true;
          session.data.sessionEpoch = 0;
          markReauthenticated(session.data, now());
          session.data.backupConfirmation = {
            userId: String(kept.id),
            // Anew: without secrets, the only time to set their own password and the others'.
            until: now() + BACKUP_CONFIRMATION_MS,
          };
        } else if (!kept) {
          session.destroy();
        }
        void logAuthEvent(deps.db, deps.log, 'backup_restore', {
          username: kept ? String(kept.username) : admin.username,
          userId: kept ? String(kept.id) : null,
          actorUsername: admin.username,
          ip: clientIp(c),
          success: true,
        });
        deps.log.info(
          {
            admin: admin.username,
            backupId: backup.manifest.backupId,
            mode,
            includesSecrets: backup.includesSecrets,
            rows: result.rows,
            counts: result.counts,
            alreadyRestored: result.alreadyRestored,
          },
          'admin restored a backup',
        );
        lines.push({
          ok: true,
          mode: 'replace',
          backupId: backup.manifest.backupId,
          rows: result.rows,
          counts: result.counts,
          alreadyRestored: result.alreadyRestored,
          signedOut: !kept,
        });
        return c.body(`${lines.map((l) => JSON.stringify(l)).join('\n')}\n`, 200, {
          'Content-Type': 'application/x-ndjson',
          'Cache-Control': 'no-store',
        });
      } catch (err) {
        if (err instanceof BackupFileError) {
          deps.log.warn({ code: err.code }, `restore refused: ${err.message}`);
          return c.json(
            {
              error: err.message,
              code: err.code,
              ...(err.over && { over: err.over }),
              ...(err.items && { items: err.items }),
            },
            400,
          );
        }
        if (err instanceof BackupJobBusy) return c.json(JOB_RUNNING, 409);
        if (err instanceof UploadStalledError) {
          c.header('Connection', 'close');
          return c.json(
            {
              error: 'The file stopped arriving, or took too long; nothing was changed.',
              code: 'upload_stalled',
            },
            408,
          );
        }
        if (err instanceof PlanChanged) {
          return c.json(
            { error: 'This server changed since the dry run. Run it again.', code: 'plan_changed' },
            409,
          );
        }
        deps.log.error({ err }, 'restore failed');
        if (isDiskFull(err)) return c.json(DISK_FULL, 500);
        return c.json({ error: 'The restore failed; nothing was changed.' }, 500);
      } finally {
        if (staged) await drop(staged);
        job = null;
      }
    },
    { ...ADMIN, rawBody: true },
  );
}

/** The most an upload may take in all: 2 GB at 100 kB/s. It holds the one job there is, however little it sends. */
const UPLOAD_MAX_MS = 6 * 3_600_000;

/**
 * Writes the request body to `stage`; false past `max` bytes (refused on a declared length before reading). Throws
 * UploadStalledError when nothing comes for `stallMs`, or when all of it takes more than `totalMs`: the server's own limit is lifted for this request.
 */
export async function receiveUpload(
  req: Request,
  max: number,
  stage: Pick<StageWriter, 'size' | 'write'>,
  stallMs = STALL_MS.download,
  totalMs = UPLOAD_MAX_MS,
): Promise<boolean> {
  const declared = Number(req.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > max) {
    await req.body?.cancel().catch(() => {});
    return false;
  }
  if (!req.body) return true;
  const reader = req.body.getReader();
  const until = performance.now() + totalMs;
  for (;;) {
    const left = until - performance.now();
    if (left <= 0) throw new UploadStalledError('too long');
    const { done, value } = await unlessStalled(reader.read(), Math.min(stallMs, left));
    if (done) return true;
    if (stage.size + value.byteLength > max) {
      await reader.cancel().catch(() => {});
      return false;
    }
    await stage.write(value);
  }
}

async function unlessStalled<T>(next: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const silence = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new UploadStalledError('nothing received')), ms);
  });
  try {
    return await Promise.race([next, silence]);
  } finally {
    clearTimeout(timer);
  }
}
