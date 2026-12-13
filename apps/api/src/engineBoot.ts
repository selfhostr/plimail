// Brings every mail account up when the process starts, without storming a host.
import type { MailEngine } from '@plimail/contract';
import type { Database, Logger } from '@plimail/core';
import { providerProfile } from '@plimail/imap';
import { sql } from 'kysely';

export type BootAccount = { id: string; host: string | null; oauthProvider: string | null };

/**
 * Every enabled IMAP account with a host, and every enabled JMAP account (same `enabled = true` rule as
 * `EngineMailConnections`). A JMAP account is spaced by its session URL's host.
 */
export async function enabledAccounts(db: Database): Promise<BootAccount[]> {
  const rows = await db
    .selectFrom('email_accounts')
    .select(['id', 'protocol', 'imap_host', 'oauth_provider'])
    .select(
      sql<string | null>`(SELECT session_url FROM jmap_accounts j WHERE j.account_id = email_accounts.id)`.as(
        'session_url',
      ),
    )
    .where('enabled', '=', true)
    .where((eb) =>
      eb.or([
        eb.and([eb('protocol', '=', 'imap'), eb('imap_host', 'is not', null)]),
        eb('protocol', '=', 'jmap'),
      ]),
    )
    .orderBy('created_at')
    .execute();
  return rows.map((r) => ({
    id: r.id,
    host: r.protocol === 'jmap' ? hostOf(r.session_url) : r.imap_host,
    oauthProvider: r.oauth_provider,
  }));
}

function hostOf(url: string | null): string | null {
  try {
    return url ? new URL(url).hostname : null;
  } catch {
    return null;
  }
}

export type BootRun = {
  /** Settles once every start has run or was cancelled; never rejects. */
  done: Promise<void>;
  /** Drops the starts not yet due (shutdown). Starts already running are left to the engine's shutdown. */
  cancel(): void;
};

/**
 * Starts each account once, spaced like the connection manager's own stagger (imap SPEC rule 26): the
 * next start on the same host waits the provider's `connectStaggerMs` more, up to twice that when many
 * accounts start together. Different hosts do not wait for each other. Starts are not chained: a slow or failing account delays no other.
 */
export function startAccounts(
  engine: Pick<MailEngine, 'start'>,
  accounts: BootAccount[],
  log: Logger,
): BootRun {
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const pending = new Set<() => void>();
  let cancelled = false;
  const factor = Math.min(1 + accounts.length / 25, 2);
  // One clock per host: accounts on different hosts start together, those on one host are spaced.
  const delays = new Map<string, number>();
  let last = 0;
  const runs = accounts.map((account) => {
    const key = (account.host ?? '').toLowerCase();
    const at = delays.get(key) ?? 0;
    last = Math.max(last, at);
    const base = providerProfile(account.host ?? '', account.oauthProvider).connectStaggerMs ?? 200;
    delays.set(key, at + Math.round(base * factor));
    return new Promise<boolean>((resolve) => {
      const skip = () => resolve(false);
      pending.add(skip);
      const t = setTimeout(() => {
        timers.delete(t);
        pending.delete(skip);
        resolve(true);
      }, at);
      timers.add(t);
    }).then(async (due) => {
      if (!due || cancelled) return;
      try {
        await engine.start(account.id);
      } catch (err) {
        log.error({ err, accountId: account.id }, 'mail account did not start at boot');
      }
    });
  });
  if (accounts.length) log.info({ accounts: accounts.length, lastStartMs: last }, 'starting mail accounts');
  return {
    done: Promise.all(runs).then(() => {}),
    cancel() {
      cancelled = true;
      for (const t of timers) clearTimeout(t);
      timers.clear();
      for (const skip of pending) skip();
      pending.clear();
    },
  };
}
