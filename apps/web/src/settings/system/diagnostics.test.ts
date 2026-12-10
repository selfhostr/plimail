import { describe, expect, it } from 'vitest';
import { accountRef, buildReport, providerLabel, redact } from './diagnostics.ts';

const input = {
  generatedAt: '2026-12-03T12:00:00.000Z',
  webVersion: '0.1.0',
  server: { version: '0.1.0', sha: '9a3f1c7d2e4b5a60aaaa' },
  serverReport: null,
  hide: ['Perso', 'imap.example.org'],
  userAgent: 'Mozilla/5.0',
  language: 'fr-CH',
  accounts: [
    {
      ref: 'a1b2c3d4e5',
      provider: 'autre',
      enabled: true,
      lastSync: '2026-12-03T11:59:00.000Z',
      syncError: 'LOGIN failed for noe@example.org password=hunter2 see https://x.example/y',
      syncErrorCode: 'auth_failed',
      engine: {
        state: 'failed',
        mode: 'idle' as const,
        connected: false,
        idling: false,
        recentErrors: [{ at: '2026-12-03T11:58:00.000Z', code: 'connection', error: 'ECONNRESET' }],
      },
    },
  ],
  pageErrors: [{ at: '2026-12-03T11:00:00.000Z', message: 'Boom for mathieu@example.org' }],
};

describe('diagnostic report', () => {
  it('says the versions, each account state and the recent errors', () => {
    const text = buildReport(input);
    expect(text).toContain('Application web : 0.1.0');
    expect(text).toContain('Serveur : 0.1.0 (9a3f1c7d2e4b)');
    expect(text).toContain('Compte 1 : a1b2c3d4e5');
    expect(text).toContain('fournisseur : autre');
    expect(text).toContain('état : failed, mode idle, non connecté, IDLE inactif');
    expect(text).toContain('erreur récente : 2026-12-03T11:58:00.000Z connection ECONNRESET');
  });

  it('carries no address, password nor link', () => {
    const text = buildReport(input);
    expect(text).not.toMatch(/@example\.org/);
    expect(text).not.toContain('hunter2');
    expect(text).not.toContain('https://');
    expect(text).toContain('[adresse]');
  });

  it('masks long opaque strings', () => {
    expect(redact(`session ${'a1B2'.repeat(10)} ended`)).toBe('session [masqué] ended');
  });
});

describe('what identifies an account', () => {
  const withNames = {
    ...input,
    accounts: [
      {
        ...input.accounts[0],
        syncError: 'getaddrinfo ENOTFOUND imap.example.org for the Perso mailbox',
      },
    ],
  };

  it('never writes the account name nor its host, even inside an error text', () => {
    const text = buildReport(withNames);
    expect(text).not.toMatch(/imap\.example\.org/i);
    expect(text).not.toMatch(/perso/i);
    expect(text).toContain('ENOTFOUND [masqué]');
  });

  it('says the server part is unavailable when the call failed', () => {
    expect(buildReport(input)).toContain('partie serveur indisponible');
  });

  it('adds the server part, by pseudonym', () => {
    const text = buildReport({
      ...input,
      serverReport: {
        generatedAt: '2026-12-03T12:00:00.000Z',
        salt: 'ab'.repeat(16),
        server: { version: '0.1.0', sha: '9a3f1c7d2e4b', node: 'v22.20.0', uptimeSeconds: 90 },
        database: { ok: true, latencyMs: 3, migrations: { count: 33, latest: '0064_x' } },
        totals: { accounts: 1, folders: 4, messages: 120, pendingFlagPushes: 2 },
        accounts: [
          {
            ref: 'a1b2c3d4e5',
            provider: 'gmail',
            authType: 'oauth',
            enabled: true,
            state: 'failed',
            mode: null,
            connected: false,
            idling: false,
            problem: true,
            syncErrorCode: 'auth_failed',
            recentErrors: { connection: 2 },
            lastSyncAgeSeconds: 600,
            folders: 4,
            messages: 120,
            pendingFlagPushes: 2,
          },
        ],
      },
    });
    expect(text).toContain('Compte a1b2c3d4e5 : gmail, OAuth, actif');
    expect(text).toContain('erreurs récentes : connection x2');
    expect(text).toContain('120 messages en cache');
    expect(text).not.toContain('partie serveur indisponible');
  });

  it('computes the pseudonym the server computes (HMAC-SHA256 of the id, key = salt)', async () => {
    // Same vector as accountRef in apps/api/src/routes/diagnostics.test.ts
    expect(await accountRef('ab12cd34ef56ab12cd34ef56ab12cd34', 'acct-1')).toBe('d6efe77320');
  });

  it('labels the provider without the host', () => {
    expect(providerLabel('imap.gmail.com', null)).toBe('gmail');
    expect(providerLabel(null, 'microsoft')).toBe('outlook');
    expect(providerLabel('mail.my-company.example', null)).toBe('autre');
  });
});
