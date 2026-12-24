import { describe, expect, it } from 'vitest';
import { buildNotices, type NoticeSources, unreadCount, withLocal } from './notices.ts';

const account = (over: Partial<NoticeSources['accounts'][number]> = {}) => ({
  id: 'a1',
  name: 'Perso',
  enabled: true,
  sync_error: null,
  sync_error_code: null,
  oauth_provider: null,
  ...over,
});

const none: NoticeSources = {
  accounts: [],
  scheduled: [],
  update: null,
  server: [],
  local: { read: [], cleared: [] },
};

const broken = account({ sync_error: 'AUTHENTICATIONFAILED', sync_error_code: 'auth_failed' });

describe('buildNotices', () => {
  it('lists an account error while it lasts, linked to that account on the status page', () => {
    const [n, ...rest] = buildNotices({ ...none, accounts: [broken, account({ id: 'a2' })] });
    expect(rest).toEqual([]);
    expect(n).toMatchObject({
      level: 'error',
      title: 'Perso : Mot de passe refusé',
      href: '/status?account=a1',
      read: false,
      origin: 'local',
    });
    // A disabled account's stored error is not news.
    expect(buildNotices({ ...none, accounts: [{ ...broken, enabled: false }] })).toEqual([]);
  });

  it('keeps a cleared error cleared, but shows a different error of the same account', () => {
    const [first] = buildNotices({ ...none, accounts: [broken] });
    const local = withLocal(none.local, { cleared: [first?.id ?? ''] });
    expect(buildNotices({ ...none, accounts: [broken], local })).toEqual([]);
    const other = { ...broken, sync_error: 'ETIMEDOUT', sync_error_code: 'connection' };
    expect(buildNotices({ ...none, accounts: [other], local })).toHaveLength(1);
  });

  it('lists failed and uncertain scheduled sends only', () => {
    const base = {
      version: 1,
      dueAt: '2026-11-30T08:00:00Z',
      failureDetail: null,
      summary: { subject: 'Devis' },
    };
    const notices = buildNotices({
      ...none,
      scheduled: [
        { ...base, id: 's1', status: 'failed', failureDetail: '550 Relaying denied' },
        { ...base, id: 's2', status: 'uncertain' },
        { ...base, id: 's3', status: 'scheduled' },
        { ...base, id: 's4', status: 'sent' },
      ],
    });
    expect(notices.map((n) => [n.title, n.detail])).toEqual([
      ['Envoi programmé échoué', 'Devis · 550 Relaying denied'],
      [
        'Envoi programmé incertain',
        "Devis · Le serveur n'a pas confirmé l'envoi : vérifiez avant de renvoyer.",
      ],
    ]);
  });

  it('announces a new version once, with its release notes', () => {
    const update = { current: '1.4.0', latest: '1.5.0', url: 'https://x.test/v1.5.0', updateAvailable: true };
    const [n] = buildNotices({ ...none, update });
    expect(n).toMatchObject({ id: 'update:1.5.0', href: 'https://x.test/v1.5.0', external: true });
    expect(buildNotices({ ...none, update: { ...update, updateAvailable: false } })).toEqual([]);
  });

  it("takes the server's items with their own read state, current conditions first then newest first", () => {
    const notices = buildNotices({
      ...none,
      accounts: [broken],
      server: [
        {
          id: 'r',
          kind: 'rule_failed',
          at: '2026-11-30T08:00:00Z',
          title: 'Factures',
          detail: 'gone',
          accountId: null,
          ref: null,
          read: false,
        },
        {
          id: 'q',
          kind: 'ai_quota',
          at: '2026-11-30T08:30:00Z',
          title: 'OpenRouter',
          detail: '429',
          accountId: null,
          ref: null,
          read: true,
        },
      ],
    });
    expect(notices.map((n) => n.id)).toEqual([notices[0]?.id, 'server:q', 'server:r']);
    expect(notices[0]?.id.startsWith('account:')).toBe(true);
    expect(notices.find((n) => n.id === 'server:r')).toMatchObject({
      title: 'Règle en échec : Factures',
      href: '/settings/rules',
      origin: 'server',
    });
    expect(unreadCount(notices)).toBe(2);
  });

  it('marks local items read from the stored state', () => {
    const [n] = buildNotices({ ...none, accounts: [broken] });
    const local = withLocal(none.local, { read: [n?.id ?? ''] });
    expect(unreadCount(buildNotices({ ...none, accounts: [broken], local }))).toBe(0);
  });
});

describe('withLocal', () => {
  it('adds without duplicates and keeps the latest ids only', () => {
    const s = withLocal({ read: ['a', 'b'], cleared: [] }, { read: ['b', 'c', 'd'] }, 3);
    expect(s.read).toEqual(['b', 'c', 'd']);
  });
});

describe('new sign-in notification', () => {
  it('is worded in French with its own kind, and links to the security settings', () => {
    const [n] = buildNotices({
      ...none,
      server: [
        {
          id: 'n1',
          kind: 'new_sign_in',
          at: '2026-12-03T10:00:00Z',
          title: 'New sign-in from a QR code',
          detail: 'Firefox on Linux from 203.0.113.7 (Lausanne)',
          accountId: null,
          ref: null,
          read: false,
        },
      ],
    });
    expect(n).toMatchObject({
      kind: 'new_sign_in',
      level: 'info',
      title: 'Nouvelle connexion par code QR',
      detail: 'Firefox on Linux from 203.0.113.7 (Lausanne)',
      href: '/settings/security',
    });
  });
});

describe('security notification', () => {
  const one = (ref: string, detail: string) =>
    buildNotices({
      ...none,
      server: [
        {
          id: 'n2',
          kind: 'security',
          at: '2026-12-24T10:00:00Z',
          title: 'Server words',
          detail,
          accountId: null,
          ref,
          read: false,
        },
      ],
    })[0];

  it('is worded by what changed, and keeps the server words for one it does not know', () => {
    expect(one('passkey_added', '203.0.113.7')).toMatchObject({
      level: 'warn',
      title: 'Clé d’accès ajoutée',
      detail: '203.0.113.7',
      href: '/settings/security',
    });
    expect(one('still_acting', '3')).toMatchObject({ detail: null });
    expect(one('later', 'x')?.title).toBe('Server words');
  });
});

describe('the notice about a shared calendar', () => {
  it('says in one line that it moved, or asks who it is for', () => {
    const line = (ref: string) =>
      buildNotices({
        ...none,
        server: [
          {
            id: 'n3',
            kind: 'calendar_share',
            at: '2026-12-24T10:00:00Z',
            title: 'Famille',
            detail: 'info@example.org',
            accountId: null,
            ref,
            read: false,
          },
        ],
      })[0];
    expect(line('moved:c1')).toMatchObject({
      level: 'info',
      title:
        'Le partage de « Famille » avec info@example.org passe à une autre personne, qui a prouvé cette adresse',
      detail: null,
      href: '/calendar',
    });
    expect(line('ask:c1')?.title).toBe(
      'Une autre personne a prouvé info@example.org : à qui partager « Famille » ?',
    );
  });
});
