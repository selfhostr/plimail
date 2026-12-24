// The connection settings are read when an IMAP session opens, and a session stays open for days: one opened
// while a setting allowed it would outlive the administrator turning that setting off.
import type { MailEngine } from '@plimail/contract';
import type { Database, Logger } from '@plimail/core';
import type { ConnectionSettings } from './store.ts';

/** Between two accounts, so that one mail server does not get every login at once. */
const STAGGER_MS = 200;

/**
 * Closes and opens again the running IMAP sessions that a setting just turned off may have allowed: insecure
 * TLS, the accounts without implicit TLS or whose certificate is not checked; private hosts, all of them. An
 * account that no longer connects says why, as any account does. Never throws.
 */
export async function reopenAfterPolicyChange(
  deps: {
    db: Database;
    engine: Pick<MailEngine, 'start' | 'stop' | 'health'>;
    log: Pick<Logger, 'info' | 'warn'>;
  },
  before: ConnectionSettings,
  after: ConnectionSettings,
  staggerMs = STAGGER_MS,
): Promise<void> {
  const tls = before.allowInsecureTls && !after.allowInsecureTls;
  const hosts = before.allowPrivateHosts && !after.allowPrivateHosts;
  if (!tls && !hosts) return;
  const { db, engine, log } = deps;
  try {
    const rows = await db
      .selectFrom('email_accounts')
      .select(['id', 'imap_tls', 'imap_skip_tls_verify'])
      .where('protocol', '=', 'imap')
      .where('enabled', 'is not', false)
      .execute();
    const running = rows
      .filter((r) => hosts || r.imap_tls === false || r.imap_skip_tls_verify === true)
      .map((r) => r.id)
      .filter((id) => engine.health(id).state !== 'stopped');
    // All closed before the first opens: accounts on one mailbox share a session, which only the last one ends.
    for (const id of running) await engine.stop(id);
    log.info({ accounts: running.length }, 'connection settings tightened: IMAP sessions opened again');
    for (const id of running) {
      await engine.start(id).catch((err) => log.warn({ err, accountId: id }, 'account not started again'));
      await new Promise((r) => setTimeout(r, staggerMs));
    }
  } catch (err) {
    log.warn({ err }, 'IMAP sessions not opened again after a change of the connection settings');
  }
}
