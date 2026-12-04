// The out-of-office reply of a mail account: specs/api/autoreply.md. Contract: packages/contract/src/api/autoreply.ts.
// Reading never connects anywhere; a save may write Plimail's Sieve script (ManageSieve) and stores the settings.
// Plimail's own replies are sent by autoreply/responder.ts, started by main.ts.
import { autoreplyRoutes } from '@plimail/contract';
import type { Context } from 'hono';
import type { AccountRow } from '../accounts/store.ts';
import {
  AutoreplySieveError,
  applyAutoreply,
  findServerVacation,
  validateSettings,
} from '../autoreply/service.ts';
import type { SieveReason } from '../autoreply/sieveVacation.ts';
import { type AutoreplyRow, DEFAULT_SETTINGS, getSettings } from '../autoreply/store.ts';
import type { AppEnv } from '../env.ts';
import { mappingsOf, roleFolder } from '../mail/store.ts';
import type { Api } from '../route.ts';
import { appSieve } from '../sieve/accountSieve.ts';
import { UUID_RE } from './helpers.ts';

const [get, update] = autoreplyRoutes;

/** Saves a minute per user: each may log in to the mail server (ManageSieve). */
export const AUTOREPLY_SAVES_PER_MINUTE = 10;
/** Server reads a minute per user by autoreply.get, a budget apart from the saves. */
export const AUTOREPLY_READS_PER_MINUTE = 10;
/** How long an account found without a server vacation is not read again by autoreply.get. */
export const CHECK_TTL_MS = 60 * 60_000;

const NOT_FOUND = { error: 'Not found' } as const;

const STATUS: Record<SieveReason, 400 | 409 | 502 | 503> = {
  oauth: 400,
  not_imap: 400,
  no_vacation: 400,
  no_dates: 400,
  read_only: 503,
  plimail_edited: 409,
  other_active: 409,
  unavailable: 502,
  auth_failed: 502,
  rejected: 502,
  failed: 502,
};

function view(accountId: string, row: AutoreplyRow | null) {
  const s = row ?? {
    ...DEFAULT_SETTINGS,
    engine: null,
    engineReason: null,
    updatedAt: null,
    sievePending: false,
  };
  return {
    accountId,
    enabled: s.enabled,
    startDate: s.startDate,
    endDate: s.endDate,
    timeZone: s.timeZone,
    subjectMode: s.subjectMode,
    subject: s.subject,
    bodyText: s.bodyText,
    bodyHtml: s.bodyHtml,
    intervalDays: s.intervalDays,
    mode: s.mode,
    engine: s.engine,
    engineReason: s.engineReason,
    updatedAt: s.updatedAt ? s.updatedAt.toISOString() : null,
    sievePending: s.sievePending,
  };
}

export function registerAutoreplyRoutes(api: Api): void {
  const { deps } = api;
  /** Accounts whose server was read and held no vacation, and when (per process). */
  const checked = new Map<string, number>();
  const remember = (accountId: string) => {
    if (checked.size >= 10_000) checked.clear();
    checked.set(accountId, Date.now());
  };

  async function account(c: Context<AppEnv>, accountId: string): Promise<AccountRow | null> {
    if (!UUID_RE.test(accountId)) return null;
    const row = await deps.mailAccounts.store.find(c.get('userId'), accountId);
    return row?.protocol === 'imap' ? row : null;
  }

  api.route(get, async (c, { params }) => {
    const row = await account(c, params.accountId);
    if (!row) return c.json(NOT_FOUND, 404);
    const stored = await getSettings(deps.db, row.id);
    if (stored) return c.json(view(row.id, stored), 200);
    // No settings yet: a vacation already on the server (old backend, server filters) is shown and kept in
    // step. One ManageSieve read per account per CHECK_TTL_MS (an account found without one is remembered),
    // within a per-user budget of its own; past it, the defaults.
    const userId = c.get('userId');
    let found: AutoreplyRow | null = null;
    const checkedAt = checked.get(row.id);
    if (checkedAt === undefined || Date.now() - checkedAt > CHECK_TTL_MS) {
      const limit = deps.mailAccounts.rateLimiter.consume(
        `autoreply-read:${userId}`,
        AUTOREPLY_READS_PER_MINUTE,
        60_000,
      );
      if (!limit.limited) {
        found = await findServerVacation({ db: deps.db, sieve: appSieve(deps), log: deps.log }, row, userId);
        if (!found) remember(row.id);
      }
    }
    return c.json(view(row.id, found), 200);
  });

  api.route(
    update,
    async (c, { params, body }) => {
      const row = await account(c, params.accountId);
      if (!row) return c.json(NOT_FOUND, 404);
      const checked = validateSettings(body);
      if (!checked.ok) return c.json({ error: checked.error, code: 'invalid_autoreply' }, 400);
      const userId = c.get('userId');
      const limit = deps.mailAccounts.rateLimiter.consume(
        `autoreply:${userId}`,
        AUTOREPLY_SAVES_PER_MINUTE,
        60_000,
      );
      if (limit.limited) {
        return c.json({ error: 'Too many saves; try again in a minute', code: 'rate_limited' }, 429);
      }
      try {
        const saved = await applyAutoreply(
          {
            db: deps.db,
            sieve: appSieve(deps),
            log: deps.log,
            trashFolder: (a) => roleFolder(deps.db, a.id, mappingsOf(a.folder_mappings), 'trash'),
          },
          row,
          userId,
          checked.value,
        );
        return c.json(view(row.id, saved), 200);
      } catch (err) {
        if (!(err instanceof AutoreplySieveError)) throw err;
        const reason = err.cause.reason;
        deps.log.warn({ accountId: row.id, reason }, 'autoreply: Sieve write failed, nothing saved');
        return c.json({ error: err.message, code: `sieve_${reason}` }, STATUS[reason]);
      }
    },
    {
      onInvalid: (c, part) =>
        part === 'body'
          ? c.json({ error: 'Invalid out-of-office reply', code: 'invalid_autoreply' }, 400)
          : c.json({ error: `Invalid ${part}` }, 400),
    },
  );
}
