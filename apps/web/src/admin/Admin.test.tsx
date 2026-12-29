import { route } from '@plimail/client';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse } from 'msw';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { adminHandlers, adminMock, resetAdminMocks } from '../mocks/admin.ts';
import { setMyChatRole } from '../mocks/chat.ts';
import * as fx from '../mocks/fixtures.ts';
import { server } from '../mocks/server.ts';
import { mockRoute } from '../mocks/settings/route.ts';
import { settingsPage } from '../test/dialogs.ts';
import { renderApp } from '../test/renderApp.tsx';
import { midnight } from './AuditSection.tsx';
import { listUsersRoute, statusRoute } from './proposedRoutes.ts';

beforeEach(() => {
  setMyChatRole('admin');
  resetAdminMocks();
  server.use(...adminHandlers);
});

const notAdmin = () =>
  server.use(mockRoute(route('auth.me'), () => ({ user: { ...fx.me, isAdmin: false } })));

async function open(section = 'users', heading = 'Utilisateurs') {
  const user = userEvent.setup();
  const view = await renderApp(`/settings/admin/${section}`);
  await screen.findByRole('heading', { level: 1, name: heading });
  return { user, ...view };
}

function rowOf(name: string): HTMLElement {
  const list = screen.getByRole('list', { name: 'Utilisateurs' });
  const item = within(list)
    .getAllByRole('listitem')
    .find((li) => li.querySelector('a')?.textContent === name);
  if (!item) throw new Error(`no row for ${name}`);
  return item;
}

async function menuAction(user: ReturnType<typeof userEvent.setup>, name: string, action: string) {
  await user.click(within(rowOf(name)).getByRole('button', { name: `Actions pour ${name}` }));
  await user.click(await screen.findByRole('menuitem', { name: new RegExp(`^${action}`) }));
}

const adminGroup = () =>
  within(screen.getByRole('navigation', { name: 'Sections des réglages' })).queryByRole('group', {
    name: 'Administration',
  });

describe('admin: access', () => {
  it('shows « Accès réservé » to a user who is not an admin, under no name of an admin page', async () => {
    notAdmin();
    setMyChatRole('member');
    await renderApp('/settings/admin/users');
    expect(await screen.findByRole('heading', { level: 2, name: 'Accès réservé' })).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1, name: 'Administration' })).toBeTruthy();
    expect(screen.queryByRole('list', { name: 'Utilisateurs' })).toBeNull();
    expect(adminGroup()).toBeNull();
  });

  it('gives a user who is not an admin no Administration group in the navigation of Réglages', async () => {
    notAdmin();
    setMyChatRole('member');
    await renderApp('/settings/system');
    await screen.findByRole('heading', { level: 1, name: 'Aide et à propos' });
    expect(adminGroup()).toBeNull();
    expect(screen.queryByRole('link', { name: 'Utilisateurs' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Journal d’activité' })).toBeNull();
  });

  it('gives an admin of the organisation who is not one of the instance the bots, and nothing else', async () => {
    notAdmin();
    await renderApp('/settings/admin/bots');
    await settingsPage('Bots');
    // The page of the bots is a chunk of its own: its first load takes longer than a render.
    expect(await screen.findByRole('button', { name: 'Nouveau bot' }, { timeout: 5000 })).toBeTruthy();
    const group = await waitFor(() => {
      const g = adminGroup();
      if (!g) throw new Error('no Administration group yet');
      return g;
    });
    expect(
      within(group)
        .getAllByRole('link')
        .map((a) => a.textContent),
    ).toEqual(['Bots']);
  });

  it('refuses the bots to an admin of the instance who is a member of the organisation', async () => {
    setMyChatRole('member');
    await renderApp('/settings/admin/bots');
    expect(await screen.findByRole('heading', { level: 2, name: 'Accès réservé' })).toBeTruthy();
    expect(screen.getByText(/administrateurs de l’organisation gèrent les bots/)).toBeTruthy();
    expect(within(adminGroup() as HTMLElement).queryByRole('link', { name: 'Bots' })).toBeNull();
  });

  it('lists the pages of the administration in the navigation of Réglages for an admin', async () => {
    const user = userEvent.setup();
    const { router } = await renderApp('/settings/general');
    await screen.findByRole('heading', { level: 1, name: 'Général' });
    const group = await waitFor(() => {
      const g = adminGroup();
      if (!g) throw new Error('no Administration group yet');
      return g;
    });
    expect(
      within(group)
        .getAllByRole('link')
        .map((a) => [a.textContent, a.getAttribute('href')]),
    ).toEqual([
      ['Utilisateurs', '/settings/admin/users'],
      ['Inscriptions', '/settings/admin/signup'],
      ['Organisations', '/settings/admin/chat'],
      ['Bots', '/settings/admin/bots'],
      ['Services et clés', '/settings/admin/services'],
      ['Mails automatiques', '/settings/admin/email'],
      ['État du serveur', '/settings/admin/health'],
      ['Sauvegarde', '/settings/admin/backup'],
      ['Journal d’activité', '/settings/admin/audit'],
    ]);
    await user.click(within(group).getByRole('link', { name: 'État du serveur' }));
    await settingsPage('État du serveur');
    expect(router.state.location.pathname).toBe('/settings/admin/health');
    // Another route draws the window again: the group is looked up anew.
    const after = adminGroup();
    expect(
      after && within(after).getByRole('link', { name: 'État du serveur' }).getAttribute('aria-current'),
    ).toBe('page');
  });

  it('finds « Services et clés » by what it holds', async () => {
    const user = userEvent.setup();
    await renderApp('/settings/admin/users');
    await screen.findByRole('heading', { level: 1, name: 'Utilisateurs' });
    await user.type(screen.getByRole('searchbox', { name: 'Rechercher un réglage' }), 'giphy');
    const group = adminGroup();
    expect(
      group &&
        within(group)
          .getAllByRole('link')
          .map((a) => a.textContent),
    ).toEqual(['Services et clés']);
  });

  it('no longer has a link out of Réglages in Système', async () => {
    await renderApp('/settings/system');
    await screen.findByRole('heading', { level: 1, name: 'Aide et à propos' });
    expect(screen.queryByRole('link', { name: "Ouvrir l'administration" })).toBeNull();
  });

  it('opens the old addresses of the administration on the same page of Réglages', async () => {
    const { router } = await renderApp('/admin/backup');
    await settingsPage('Sauvegarde');
    expect(router.state.location.pathname).toBe('/settings/admin/backup');
  });

  it('shows « Accès réservé » when the server answers 403 (an admin demoted meanwhile)', async () => {
    server.use(
      mockRoute(listUsersRoute, () => HttpResponse.json({ error: 'Admin access required' }, { status: 403 })),
    );
    await renderApp('/settings/admin/users');
    expect(await screen.findByRole('heading', { level: 2, name: 'Accès réservé' })).toBeTruthy();
  });
});

describe('admin: users', () => {
  it('lists every user with role, state and 2FA', async () => {
    await open();
    await screen.findByPlaceholderText('Rechercher parmi 7 utilisateurs');
    expect(within(rowOf('noe')).getByText('vous')).toBeTruthy();
    expect(within(rowOf('theo')).getByText('Administrateur')).toBeTruthy();
    expect(within(rowOf('marie')).getByText('Désactivé')).toBeTruthy();
    expect(within(rowOf('julien')).getByText('Absente')).toBeTruthy();
    expect(within(rowOf('claire')).getByText('Membre')).toBeTruthy();
    expect(within(rowOf('claire')).getByText('Activée')).toBeTruthy();
  });

  it('searches by name or recovery address', async () => {
    const { user } = await open();
    await screen.findByPlaceholderText('Rechercher parmi 7 utilisateurs');
    await user.type(screen.getByRole('searchbox', { name: 'Rechercher un utilisateur' }), 'atelier-bois');
    await waitFor(() => expect(screen.getAllByRole('listitem')).toHaveLength(1));
    expect(rowOf('atelier')).toBeTruthy();
  });

  it('deletes a user only once their name is typed exactly', async () => {
    const { user } = await open();
    await screen.findByPlaceholderText('Rechercher parmi 7 utilisateurs');
    await menuAction(user, 'claire', 'Supprimer');
    const d = await screen.findByRole('alertdialog', { name: 'Supprimer claire ?' });
    const confirm = within(d).getByRole('button', { name: 'Supprimer définitivement' });
    expect(confirm.hasAttribute('disabled') || confirm.getAttribute('aria-disabled') === 'true').toBe(true);
    await user.type(within(d).getByLabelText('Tapez « claire » pour confirmer'), 'Claire');
    await user.click(confirm);
    expect(adminMock.users.some((u) => u.username === 'claire')).toBe(true);
    await user.clear(within(d).getByLabelText('Tapez « claire » pour confirmer'));
    await user.type(within(d).getByLabelText('Tapez « claire » pour confirmer'), 'claire');
    await user.click(within(d).getByRole('button', { name: 'Supprimer définitivement' }));
    expect(await screen.findByText('claire est supprimé.')).toBeTruthy();
    expect(adminMock.users.some((u) => u.username === 'claire')).toBe(false);
    await waitFor(() => expect(screen.queryByText('claire.martin@gmail.com', { exact: false })).toBeNull());
  });

  it('disables and reactivates a user', async () => {
    const { user } = await open();
    await screen.findByPlaceholderText('Rechercher parmi 7 utilisateurs');
    await menuAction(user, 'julien', 'Désactiver');
    const d = await screen.findByRole('alertdialog', { name: 'Désactiver julien ?' });
    await user.click(within(d).getByRole('button', { name: 'Désactiver' }));
    expect(await screen.findByText('julien est désactivé.')).toBeTruthy();
    await waitFor(() => expect(within(rowOf('julien')).getByText('Désactivé')).toBeTruthy());
    await menuAction(user, 'julien', 'Réactiver');
    expect(await screen.findByText('julien est réactivé.')).toBeTruthy();
    expect(adminMock.users.find((u) => u.username === 'julien')?.disabledAt).toBeNull();
  });

  it('does not offer to disable an account on a server that cannot', async () => {
    for (const u of adminMock.users) delete u.disabledAt;
    const { user } = await open();
    await screen.findByPlaceholderText('Rechercher parmi 7 utilisateurs');
    await user.click(within(rowOf('julien')).getByRole('button', { name: 'Actions pour julien' }));
    const menu = await screen.findByRole('menu');
    expect(within(menu).queryByRole('menuitem', { name: /^(Désactiver|Réactiver)/ })).toBeNull();
    expect(within(menu).getByRole('menuitem', { name: /^Supprimer/ })).toBeTruthy();
  });

  it('resets 2FA, forces a sign-out and changes the role after a confirmation', async () => {
    const { user } = await open();
    await screen.findByPlaceholderText('Rechercher parmi 7 utilisateurs');
    await menuAction(user, 'claire', 'Réinitialiser la double authentification');
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Réinitialiser' }),
    );
    expect(await screen.findByText('2FA de claire réinitialisée.')).toBeTruthy();
    expect(adminMock.users.find((u) => u.username === 'claire')?.totpEnabled).toBe(false);

    await menuAction(user, 'claire', 'Forcer la déconnexion');
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Déconnecter' }),
    );
    expect(await screen.findByText('claire est déconnecté (2 sessions).')).toBeTruthy();
    expect(adminMock.revoked).toEqual([fx.id(902)]);

    await menuAction(user, 'claire', 'Rendre administrateur');
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Rendre administrateur' }),
    );
    expect(await screen.findByText('claire est administrateur.')).toBeTruthy();
    expect(adminMock.users.find((u) => u.username === 'claire')?.isAdmin).toBe(true);
  });

  it('does not offer the destructive actions on your own account', async () => {
    const { user } = await open();
    await screen.findByPlaceholderText('Rechercher parmi 7 utilisateurs');
    await user.click(within(rowOf('noe')).getByRole('button', { name: 'Actions pour noe' }));
    const menu = await screen.findByRole('menu');
    for (const name of [/^Supprimer/, /^Désactiver/, /^Forcer la déconnexion/, /^Retirer le rôle/]) {
      expect(within(menu).getByRole('menuitem', { name }).getAttribute('aria-disabled')).toBe('true');
    }
  });

  it('creates a user and says when the name is taken', async () => {
    const { user } = await open();
    await screen.findByPlaceholderText('Rechercher parmi 7 utilisateurs');
    await user.click(screen.getByRole('button', { name: 'Créer un utilisateur' }));
    const d = await screen.findByRole('dialog', { name: 'Créer un utilisateur' });
    await user.type(within(d).getByLabelText("Nom d'utilisateur"), 'theo');
    await user.type(within(d).getByLabelText(/^Mot de passe/), 'un-mot-de-passe');
    await user.click(within(d).getByRole('button', { name: 'Créer' }));
    expect(await within(d).findByText('Ce nom d’utilisateur est déjà pris.')).toBeTruthy();
    await user.clear(within(d).getByLabelText("Nom d'utilisateur"));
    await user.type(within(d).getByLabelText("Nom d'utilisateur"), 'Lea');
    await user.click(within(d).getByRole('button', { name: 'Créer' }));
    expect(await screen.findByText('lea est créé.')).toBeTruthy();
    expect(await screen.findByPlaceholderText('Rechercher parmi 8 utilisateurs')).toBeTruthy();
  });

  it('says a new route is not on this server yet instead of failing silently', async () => {
    server.use(
      mockRoute(route('admin.listInvites'), () => ({ invites: [], total: 0 })),
      mockRoute({ method: 'POST', path: '/api/admin/users/:id/sessions/revoke' }, () =>
        HttpResponse.json({ error: 'Not found' }, { status: 404 }),
      ),
    );
    const { user } = await open();
    await screen.findByPlaceholderText('Rechercher parmi 7 utilisateurs');
    await menuAction(user, 'claire', 'Forcer la déconnexion');
    const d = await screen.findByRole('alertdialog');
    await user.click(within(d).getByRole('button', { name: 'Déconnecter' }));
    expect(await within(d).findByText('Pas encore disponible sur ce serveur.')).toBeTruthy();
  });
});

describe('admin: sign-up', () => {
  it('switches the mode and sends registration_open with it', async () => {
    const { user } = await open('signup', 'Inscriptions');
    const open_ = await screen.findByRole('radio', { name: 'Tout le monde' });
    expect((screen.getByRole('radio', { name: 'Sur invitation' }) as HTMLInputElement).checked).toBe(true);
    await user.click(open_);
    await waitFor(() => expect(adminMock.settings.registration_mode).toBe('open'));
    expect(adminMock.settings.registration_open).toBe('true');
    await user.click(screen.getByRole('radio', { name: 'Personne' }));
    await waitFor(() => expect(adminMock.settings.registration_mode).toBe('closed'));
    expect(adminMock.settings.registration_open).toBe('false');
    expect(await screen.findByText(/Les inscriptions sont fermées/)).toBeTruthy();
  });

  it('reads the old boolean, and offers no « Personne », on a server without modes', async () => {
    adminMock.settings = { registration_open: 'true' };
    await open('signup', 'Inscriptions');
    expect(((await screen.findByRole('radio', { name: 'Tout le monde' })) as HTMLInputElement).checked).toBe(
      true,
    );
    expect(screen.queryByRole('radio', { name: 'Personne' })).toBeNull();
  });

  it('splits pending invites from used or expired ones', async () => {
    const { user } = await open('signup', 'Inscriptions');
    const pending = await screen.findByRole('list', { name: 'Invitations en attente' });
    expect(within(pending).getByText('lea.dubois@exemple.ch')).toBeTruthy();
    expect(within(pending).queryByText('sam@example.org')).toBeNull();
    // The past is folded: it is looked up, not read.
    expect(screen.queryByText('sam@example.org')).toBeNull();
    await user.click(screen.getByRole('button', { name: /^Afficher : Utilisées ou expirées/ }));
    const past = await screen.findByRole('list', { name: 'Utilisées ou expirées' });
    expect(within(past).getByText(/Utilisée par sam/)).toBeTruthy();
    expect(within(past).getByText('paul.n@outlook.com')).toBeTruthy();
  });

  it('creates an invite with its expiry and says the mail did not leave', async () => {
    const { user } = await open('signup', 'Inscriptions');
    await user.click(await screen.findByRole('button', { name: 'Inviter' }));
    const d = await screen.findByRole('dialog', { name: 'Inviter quelqu’un' });
    await user.type(within(d).getByLabelText('Adresse e-mail'), 'nina@example.org');
    await user.selectOptions(within(d).getByRole('combobox', { name: 'Expiration' }), '30 jours');
    await user.click(within(d).getByRole('button', { name: "Créer l'invitation" }));
    const done = await screen.findByRole('dialog', { name: 'Invitation créée' });
    expect(within(done).getByRole('alert').textContent).toContain("Le mail n'est pas parti");
    expect(within(done).getByText(/register\?invite=/)).toBeTruthy();
    expect(adminMock.inviteBodies).toEqual([{ email: 'nina@example.org', expiresInDays: 30 }]);
  });

  it('revokes a pending invite after a confirmation', async () => {
    const { user } = await open('signup', 'Inscriptions');
    const pending = await screen.findByRole('list', { name: 'Invitations en attente' });
    await user.click(within(pending).getByRole('button', { name: "Plus d'actions : lea.dubois@exemple.ch" }));
    await user.click(await screen.findByRole('menuitem', { name: 'Révoquer' }));
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Révoquer' }),
    );
    await waitFor(() => expect(screen.queryByText('lea.dubois@exemple.ch')).toBeNull());
  });
});

describe('admin: health', () => {
  it('shows each service and names the failing account with its cause', async () => {
    await open('health', 'État du serveur');
    const services = await screen.findByRole('list', { name: 'Services' });
    expect(within(services).getByText('IDLE (temps réel)')).toBeTruthy();
    expect(within(services).getByText('Dégradé')).toBeTruthy();
    expect(screen.getByText('1 compte en échec')).toBeTruthy();
    expect(screen.getByText('contact@atelier-bois.ch (atelier)')).toBeTruthy();
    expect(screen.getByText('Authentification refusée par le serveur depuis 5 h')).toBeTruthy();
    expect(screen.getByText('0007_user_disabled', { exact: false })).toBeTruthy();
  });

  it('falls back on /api/health without admin.status, still naming failing accounts', async () => {
    adminMock.status = null;
    server.use(
      mockRoute(route('system.health'), () => ({
        status: 'degraded',
        accounts: [
          {
            accountId: fx.id(13),
            connected: false,
            idling: false,
            mode: 'idle',
            lastSyncAt: null,
            lastError: 'ETIMEDOUT',
            problem: 'not connected',
          },
        ],
      })),
    );
    await open('health', 'État du serveur');
    expect(await screen.findByText(/n'expose pas encore le détail/)).toBeTruthy();
    expect(await screen.findByText('not connected')).toBeTruthy();
    expect(screen.getByText('Dégradé')).toBeTruthy();
  });

  it('says when people use plain http or the proxy does not report https, and nothing otherwise', async () => {
    let https = { proxySilent: true, plainHttp: true };
    server.use(mockRoute(route('system.health'), () => ({ status: 'ok', accounts: [], https })));
    const { unmount } = await open('health', 'État du serveur');
    expect(await screen.findByText('Des personnes utilisent Plimail en http')).toBeTruthy();
    expect(screen.getByText('Le proxy ne signale pas le https')).toBeTruthy();
    unmount();
    https = { proxySilent: false, plainHttp: false };
    await open('health', 'État du serveur');
    await screen.findByRole('list', { name: 'Services' });
    expect(screen.queryByText('Connexion https')).toBeNull();
  });

  it('does not hide an error behind the fallback', async () => {
    server.use(mockRoute(statusRoute, () => HttpResponse.json({ error: 'boom' }, { status: 500 })));
    await open('health', 'État du serveur');
    expect(await screen.findByText("Impossible de lire l'état de l'instance.")).toBeTruthy();
  });
});

describe('admin: audit log', () => {
  it('lists sign-ins and admin actions, and filters them', async () => {
    const { user } = await open('audit', 'Journal d’activité');
    const list = await screen.findByRole('list', { name: 'Événements' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(11);
    const reset = within(list).getByText('2FA réinitialisée').closest('li');
    expect(reset?.textContent).toMatch(/par theo/);
    // What an action on someone's account was about.
    expect(within(list).getByText(/claire@asso-riviere\.example · auth_pass, imap_host/)).toBeTruthy();
    await user.click(screen.getByRole('radio', { name: 'Échecs' }));
    await waitFor(() => expect(screen.getAllByRole('listitem')).toHaveLength(2));
    await user.click(screen.getByRole('radio', { name: 'Actions admin' }));
    await waitFor(() => expect(screen.getAllByRole('listitem')).toHaveLength(4));
  });

  it('downloads what is shown, as CSV or JSON, with whole days of dates', async () => {
    const saved: string[] = [];
    vi.stubGlobal(
      'URL',
      Object.assign(URL, { createObjectURL: () => 'blob:x', revokeObjectURL: () => undefined }),
    );
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      saved.push(this.download);
    });
    const { user } = await open('audit', 'Journal d’activité');
    await user.click(await screen.findByRole('radio', { name: 'Échecs' }));
    const day = new Date().toLocaleDateString('sv');
    fireEvent.change(screen.getByLabelText('Du'), { target: { value: '2026-01-05' } });
    fireEvent.change(screen.getByLabelText('au'), { target: { value: day } });
    await user.click(await screen.findByRole('button', { name: 'Télécharger' }));
    await user.click(await screen.findByRole('menuitem', { name: 'CSV (tableur)' }));
    await waitFor(() => expect(saved).toEqual(['plimail-audit-2026-12-01.csv']));
    expect(adminMock.exports[0]).toEqual({
      kind: 'failed',
      from: new Date(2026, 0, 5).toISOString(),
      to: midnight(day, 1),
      format: 'csv',
      separator: 'semicolon',
    });
    adminMock.exportStatus = 429;
    await user.click(await screen.findByRole('button', { name: 'Télécharger' }));
    await user.click(await screen.findByRole('menuitem', { name: 'JSON' }));
    expect(await screen.findByText(/Trop de téléchargements/)).toBeTruthy();
    expect(adminMock.exports[1]?.format).toBe('json');
    click.mockRestore();
    vi.unstubAllGlobals();
  });
});
