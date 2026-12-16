import { describe, expect, it } from 'vitest';
import {
  accountHealth,
  agoLabel,
  backfillPercent,
  causeOf,
  folderCheck,
  type HealthInput,
  modeLabel,
  STALE_AFTER_MS,
  serverCounts,
} from './health.ts';
import type { AccountSyncStatus } from './routes.ts';

const NOW = new Date('2026-11-30T09:00:00+01:00');
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();

const ok = { enabled: true, sync_error: null, sync_error_code: null, last_sync: ago(120_000) };

function input(
  over: Omit<Partial<HealthInput>, 'account'> & { account?: Partial<HealthInput['account']> } = {},
): HealthInput {
  return {
    status: null,
    backfill: null,
    liveDown: false,
    now: NOW,
    ...over,
    account: { ...ok, ...over.account },
  };
}

const status = (over: Partial<AccountSyncStatus> = {}): AccountSyncStatus => ({
  accountId: 'a',
  state: 'idle',
  mode: 'idle',
  connected: true,
  idling: true,
  pollIntervalSec: null,
  lastSyncAt: ago(120_000),
  cooldownUntil: null,
  recentErrors: [],
  folders: [],
  ...over,
});

describe('accountHealth', () => {
  it('is green with the age of the last sync, and the mode when the engine gives it', () => {
    expect(accountHealth(input())).toEqual({ level: 'ok', label: 'Synchronisé il y a 2 min', cause: null });
    expect(accountHealth(input({ status: status() })).label).toBe('Synchronisé il y a 2 min · IDLE actif');
    expect(accountHealth(input({ status: status({ mode: 'poll', pollIntervalSec: 60 }) })).label).toBe(
      'Synchronisé il y a 2 min · Sondage toutes les 60 s',
    );
  });

  it('turns orange when no sync succeeded for 15 minutes, though nothing reported an error', () => {
    expect(accountHealth(input({ account: { last_sync: ago(STALE_AFTER_MS - 1) } })).level).toBe('ok');
    const stale = accountHealth(input({ account: { last_sync: ago(3 * 3_600_000) } }));
    expect(stale).toEqual({
      level: 'warn',
      label: 'Aucune synchronisation réussie depuis 3 h.',
      cause: null,
    });
  });

  it('is orange for an account that never synced, green while its first backfill runs', () => {
    expect(accountHealth(input({ account: { last_sync: null } })).level).toBe('warn');
    const first = accountHealth(input({ account: { last_sync: null }, backfill: { synced: 10, total: 90 } }));
    expect(first).toEqual({ level: 'ok', label: 'Première synchronisation en cours.', cause: null });
  });

  it('is red with the cause of the stored error, and the error wins over everything else', () => {
    const h = accountHealth(
      input({
        account: { sync_error: 'AUTHENTICATIONFAILED', sync_error_code: 'auth_failed' },
        liveDown: true,
      }),
    );
    expect(h.level).toBe('error');
    expect(h.label).toBe('Mot de passe refusé');
    expect(h.cause?.action).toBe('password');
  });

  it('is red with the French sentence of the sync_status reason, even without a stored error', () => {
    const h = accountHealth(
      input({
        account: {
          sync_status: {
            last_success_at: ago(3_600_000),
            last_error_at: ago(60_000),
            last_error_reason: 'tls',
            last_error_message: 'The secure connection failed: TLS certificate or protocol error.',
          },
        },
      }),
    );
    expect(h.level).toBe('error');
    expect(h.label).toBe('La connexion sécurisée a échoué : erreur de certificat ou de protocole TLS.');
    expect(h.cause?.action).toBe('reconnect');
    const auth = accountHealth(
      input({
        account: {
          sync_status: {
            last_success_at: null,
            last_error_at: null,
            last_error_reason: 'auth_refused',
            last_error_message: 'x',
          },
        },
      }),
    );
    expect(auth.cause?.action).toBe('password');
    // With a stored code, its short title stays the label.
    const both = accountHealth(
      input({
        account: {
          sync_error: 'x',
          sync_error_code: 'auth_failed',
          sync_status: {
            last_success_at: null,
            last_error_at: null,
            last_error_reason: 'auth_refused',
            last_error_message: 'x',
          },
        },
      }),
    );
    expect(both.label).toBe('Mot de passe refusé');
  });

  it('reads the last success of sync_status before the stored last sync, and stays green without a reason', () => {
    const h = accountHealth(
      input({
        account: {
          last_sync: ago(3 * 3_600_000),
          sync_status: {
            last_success_at: ago(60_000),
            last_error_at: null,
            last_error_reason: null,
            last_error_message: null,
          },
        },
      }),
    );
    expect(h).toEqual({ level: 'ok', label: 'Synchronisé il y a 1 min', cause: null });
  });

  it('is red when the engine says failed, with the code of its latest error', () => {
    const h = accountHealth(
      input({
        status: status({
          state: 'failed',
          recentErrors: [{ at: ago(1), code: 'oauth_reauth', error: 'x' }],
        }),
      }),
    );
    expect(h).toMatchObject({ level: 'error', label: 'Autorisation expirée' });
  });

  it('is orange during the reconnect backoff, with the time of the next try', () => {
    const until = new Date(NOW.getTime() + 4 * 60_000);
    const h = accountHealth(input({ status: status({ cooldownUntil: until.toISOString() }) }));
    expect(h.level).toBe('warn');
    expect(h.label).toMatch(/^Nouvel essai de connexion à \d\d:\d\d\.$/);
    // A backoff that already ended says nothing.
    expect(accountHealth(input({ status: status({ cooldownUntil: ago(1) }) })).level).toBe('ok');
  });

  it('does not say "synchronised" while the live connection to Plimail is down', () => {
    expect(accountHealth(input({ liveDown: true }))).toEqual({
      level: 'warn',
      label: "La connexion à Plimail est coupée : l'état peut dater.",
      cause: null,
    });
  });

  it('is grey for a disabled account, whatever else it carries', () => {
    expect(
      accountHealth(input({ account: { enabled: false, sync_error: 'x', last_sync: null } })).level,
    ).toBe('off');
  });
});

describe('causeOf', () => {
  it('maps each contract code to its copy and action, and an unknown code to connection', () => {
    expect(causeOf('oauth_reauth').action).toBe('reauth');
    expect(causeOf('ms_imap_disabled_work').action).toBe('settings');
    expect(causeOf('something_new')).toMatchObject({ id: 'connection', action: 'reconnect' });
    expect(causeOf(null).id).toBe('connection');
  });
});

describe('modeLabel', () => {
  it('says not connected rather than a mode it does not know', () => {
    expect(modeLabel({ mode: null, pollIntervalSec: null, connected: false })).toBe('Non connecté');
    expect(modeLabel({ mode: null, pollIntervalSec: null, connected: true })).toBeNull();
    expect(modeLabel({ mode: 'poll', pollIntervalSec: null, connected: true })).toBe('Sondage');
  });
});

const folder = {
  total_count: 42,
  unread_count: 3,
  cached_total_count: 42,
  cached_unread_count: 3,
  counts_known: true,
  counts_stale: false,
  server_counts_at: ago(60_000),
};

describe('serverCounts and folderCheck', () => {
  it('never passes a count the server has not observed for a known one', () => {
    expect(serverCounts({ ...folder, counts_known: false })).toEqual({ kind: 'unknown' });
    expect(folderCheck({ ...folder, counts_known: false })).toBe('unknown');
  });

  it('marks an old server count as stale, not as matching', () => {
    expect(serverCounts({ ...folder, counts_stale: true })).toMatchObject({ kind: 'known', stale: true });
    expect(folderCheck({ ...folder, counts_stale: true })).toBe('stale');
  });

  it('says when the server and the cached rows disagree', () => {
    expect(folderCheck({ ...folder, total_count: 43 })).toBe('mismatch');
    expect(folderCheck(folder)).toBe('ok');
    expect(folderCheck({ ...folder, synced: false })).toBe('not_synced');
  });
});

describe('labels', () => {
  it('backfillPercent is null until the total is known', () => {
    expect(backfillPercent({ synced: 5, total: null })).toBeNull();
    expect(backfillPercent({ synced: 1840, total: 5230 })).toBe(35);
    expect(backfillPercent({ synced: 10, total: 5 })).toBe(100);
  });

  it('agoLabel counts minutes, then hours, then gives the date', () => {
    expect(agoLabel(new Date(NOW.getTime() - 30_000), NOW)).toBe("à l'instant");
    expect(agoLabel(new Date(NOW.getTime() - 5 * 60_000), NOW)).toBe('il y a 5 min');
    expect(agoLabel(new Date(NOW.getTime() - 3 * 3_600_000), NOW)).toBe('il y a 3 h');
    expect(agoLabel(new Date('2026-11-28T08:00:00+01:00'), NOW)).toMatch(/^le 28 nov\. à 08:00$/);
  });
});
