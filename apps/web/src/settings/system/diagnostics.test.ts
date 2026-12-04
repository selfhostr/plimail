import { describe, expect, it } from 'vitest';
import { buildReport, redact } from './diagnostics.ts';

const input = {
  generatedAt: '2026-12-03T12:00:00.000Z',
  webVersion: '0.1.0',
  server: { version: '0.1.0', sha: '9a3f1c7d2e4b5a60aaaa' },
  userAgent: 'Mozilla/5.0',
  language: 'fr-CH',
  accounts: [
    {
      name: 'Perso',
      host: 'imap.example.org',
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
    expect(text).toContain('Compte 1 : Perso');
    expect(text).toContain('serveur : imap.example.org');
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
