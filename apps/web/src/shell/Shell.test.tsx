import { route } from '@plimail/client';
import { screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../app/api.ts';
import * as fx from '../mocks/fixtures.ts';
import { resetPreferences } from '../mocks/handlers.ts';
import { server } from '../mocks/server.ts';
import { chatProfileReady, expandStatus, noChat } from '../test/chatProfile.ts';
import { renderApp } from '../test/renderApp.tsx';
import { appOf } from './Shell.tsx';

const perso = fx.accounts[0]?.id as string;
const asso = fx.accounts[4]?.id as string;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 10, 30, 9, 0)); // Monday 30 November 2026, 09:00
});
afterEach(() => vi.useRealTimers());

/** The accessible name of a row with an unread count, as jsdom computes it (browsers add a space). */
function unread(label: string, count: string): RegExp {
  return new RegExp(`^${label} ?${count}$`);
}

function nav() {
  return screen.getByRole('navigation', { name: 'Boîtes aux lettres' });
}

describe('mail sidebar', () => {
  it('shows compose, the unified inbox with its count, and every account with its unread count', async () => {
    await renderApp('/mail');
    expect(screen.getByRole('button', { name: 'Écrire' })).toBeTruthy();
    expect(
      await within(nav()).findByRole('link', { name: unread('Toutes les boîtes', '12 non lus') }),
    ).toBeTruthy();
    const accounts = await within(nav()).findAllByRole('button', { expanded: false });
    expect(accounts.map((b) => b.getAttribute('aria-expanded'))).toEqual([
      'false',
      'false',
      'false',
      'false',
      'false',
    ]);
    expect(accounts.map((b) => b.textContent?.replace(/\d.*$/, ''))).toEqual([
      'selfhostr',
      'Gmail',
      'Proton',
      'Association',
      'Factures',
    ]);
    expect(within(nav()).getByRole('button', { name: unread('Proton', '1 non lu') })).toBeTruthy();
    expect(within(nav()).getByRole('button', { name: 'Factures' })).toBeTruthy();
    expect(
      within(nav())
        .getByRole('link', { name: unread('Toutes les boîtes', '12 non lus') })
        .getAttribute('aria-current'),
    ).toBe('page');
  });

  it('opens the first account with its folders in display order', async () => {
    await renderApp('/mail');
    const first = await within(nav()).findByRole('button', {
      name: unread('Perso', '3 non lus'),
      expanded: true,
    });
    expect(first).toBeTruthy();
    const panel = document.getElementById(first.getAttribute('aria-controls') ?? '') as HTMLElement;
    await within(panel).findByRole('link', { name: unread('Réception', '3 non lus') });
    expect(
      within(panel)
        .getAllByRole('link')
        .map((a) => a.textContent),
    ).toEqual(['Réception33 non lus', 'Envoyés', 'Brouillons', 'Archives', 'Corbeille']);
    expect(
      within(panel)
        .getByRole('link', { name: unread('Réception', '3 non lus') })
        .getAttribute('href'),
    ).toBe(`/mail/${perso}/INBOX`);
  });

  it('expands and collapses an account, loading its folders on first open', async () => {
    const user = userEvent.setup();
    let calls = 0;
    server.use(
      http.get('*/api/accounts/:id/folders', ({ params }) => {
        calls += 1;
        return HttpResponse.json(fx.folders[String(params.id)] ?? []);
      }),
    );
    await renderApp('/mail');
    const gmail = await within(nav()).findByRole('button', { name: unread('Gmail', '5 non lus') });
    await waitFor(() => expect(calls).toBe(1)); // Perso only
    await user.click(gmail);
    expect(gmail.getAttribute('aria-expanded')).toBe('true');
    await waitFor(() => expect(calls).toBe(2));
    expect(within(nav()).getAllByRole('link', { name: /^Réception/ })).toHaveLength(2);
    await user.click(gmail);
    expect(gmail.getAttribute('aria-expanded')).toBe('false');
    expect(within(nav()).getAllByRole('link', { name: /^Réception/ })).toHaveLength(1);
  });

  it('shows sub-folders as a tree that folds, and remembers it', async () => {
    const user = userEvent.setup();
    localStorage.clear();
    await renderApp(`/mail/${asso}/INBOX`);
    const fold = await within(nav()).findByRole('button', { name: 'Replier Projets' });
    expect(within(nav()).getByRole('link', { name: /^Copropriété/ })).toBeTruthy();
    // The arrow is part of its folder's row, before the name: the row's background takes it in.
    const projets = fold.closest('[data-folder-drop]') as HTMLElement;
    expect(projets.dataset.folderDrop).toBe('Projets');
    expect(fold.nextElementSibling?.textContent).toBe('Projets');
    await user.click(fold);
    expect(within(nav()).queryByRole('link', { name: /^Copropriété/ })).toBeNull();
    expect(JSON.parse(localStorage.getItem('plimail.folders.collapsed') ?? '[]')).toEqual([
      `${asso}:Projets`,
    ]);
    await user.click(within(nav()).getByRole('button', { name: 'Déplier Projets' }));
    expect(within(nav()).getByRole('link', { name: 'Rénovation' })).toBeTruthy();
    localStorage.clear();
  });

  it('folds the folder being read', async () => {
    const user = userEvent.setup();
    localStorage.clear();
    await renderApp(`/mail/${asso}/${encodeURIComponent('Archive/2025')}`);
    await user.click(await within(nav()).findByRole('button', { name: 'Replier 2025' }));
    expect(within(nav()).queryByRole('link', { name: /^Banque/ })).toBeNull();
    expect(within(nav()).getByRole('link', { name: '2025' }).getAttribute('aria-current')).toBe('page');
    await user.click(within(nav()).getByRole('button', { name: 'Déplier 2025' }));
    expect(within(nav()).getByRole('link', { name: /^Banque/ })).toBeTruthy();
    localStorage.clear();
  });

  it('folds every parent of the folder being read, even if that hides it, and an unrelated folder', async () => {
    const user = userEvent.setup();
    localStorage.clear();
    await renderApp(`/mail/${asso}/${encodeURIComponent('Archive/2025/Banque')}`);
    // Its parent: the folder being read goes with the rest, as in any mail client.
    await user.click(await within(nav()).findByRole('button', { name: 'Replier 2025' }));
    expect(within(nav()).queryByRole('link', { name: /^Banque/ })).toBeNull();
    await user.click(within(nav()).getByRole('button', { name: 'Déplier 2025' }));
    expect(within(nav()).getByRole('link', { name: /^Banque/ })).toBeTruthy();
    // Its grandparent, a top-level folder.
    await user.click(within(nav()).getByRole('button', { name: 'Replier Archives' }));
    expect(within(nav()).queryByRole('link', { name: '2025' })).toBeNull();
    expect(within(nav()).queryByRole('link', { name: /^Banque/ })).toBeNull();
    // A folder the folder being read is not under.
    await user.click(within(nav()).getByRole('button', { name: 'Replier Projets' }));
    expect(within(nav()).queryByRole('link', { name: /^Copropriété/ })).toBeNull();
    await user.click(within(nav()).getByRole('button', { name: 'Déplier Archives' }));
    expect(within(nav()).getByRole('link', { name: /^Banque/ })).toBeTruthy();
    expect(within(nav()).queryByRole('link', { name: /^Copropriété/ })).toBeNull();
    expect(JSON.parse(localStorage.getItem('plimail.folders.collapsed') ?? '[]')).toEqual([
      `${asso}:Projets`,
    ]);
    localStorage.clear();
  });

  it('opens the parents of the folder in the address once, then lets them fold', async () => {
    const user = userEvent.setup();
    localStorage.setItem(
      'plimail.folders.collapsed',
      JSON.stringify([`${asso}:Archive`, `${asso}:Archive/2025`, `${asso}:Projets`]),
    );
    await renderApp(`/mail/${asso}/${encodeURIComponent('Archive/2025/Banque')}`);
    expect(await within(nav()).findByRole('link', { name: /^Banque/ })).toBeTruthy();
    expect(within(nav()).getByRole('button', { name: 'Replier Archives' })).toBeTruthy();
    // The other folds are left as they were.
    expect(within(nav()).queryByRole('link', { name: /^Copropriété/ })).toBeNull();
    expect(JSON.parse(localStorage.getItem('plimail.folders.collapsed') ?? '[]')).toEqual([
      `${asso}:Projets`,
    ]);
    await user.click(within(nav()).getByRole('button', { name: 'Replier Archives' }));
    await new Promise((r) => setTimeout(r, 50));
    expect(within(nav()).queryByRole('link', { name: /^Banque/ })).toBeNull();
    expect(within(nav()).getByRole('button', { name: 'Déplier Archives' })).toBeTruthy();
    localStorage.clear();
  });

  it('folds the parent of the folder being read with the arrow keys', async () => {
    const user = userEvent.setup();
    localStorage.clear();
    await renderApp(`/mail/${asso}/${encodeURIComponent('Archive/2025/Banque')}`);
    // ← on the parent of the folder being read folds it, → opens it.
    (await within(nav()).findByRole('link', { name: '2025' })).focus();
    await user.keyboard('{ArrowLeft}');
    expect(within(nav()).queryByRole('link', { name: /^Banque/ })).toBeNull();
    await user.keyboard('{ArrowRight}');
    expect(within(nav()).getByRole('link', { name: /^Banque/ })).toBeTruthy();
    localStorage.clear();
  });

  it('folds an unselectable folder from its arrow, its name and the arrow keys', async () => {
    const user = userEvent.setup();
    localStorage.clear();
    await renderApp(`/mail/${asso}/INBOX`);
    await within(nav()).findByRole('link', { name: /^Copropriété/ });
    await user.click(within(nav()).getByRole('button', { name: 'Replier Projets' }));
    expect(within(nav()).queryByRole('link', { name: /^Copropriété/ })).toBeNull();
    const name = within(nav()).getByRole('button', { name: 'Projets' });
    await user.click(name);
    expect(within(nav()).getByRole('link', { name: /^Copropriété/ })).toBeTruthy();
    name.focus();
    await user.keyboard('{ArrowLeft}');
    expect(within(nav()).queryByRole('link', { name: /^Copropriété/ })).toBeNull();
    await user.keyboard('{ArrowRight}');
    expect(within(nav()).getByRole('link', { name: /^Copropriété/ })).toBeTruthy();
    localStorage.clear();
  });

  it('navigates to a folder and marks it current', async () => {
    const user = userEvent.setup();
    const { router } = await renderApp('/mail');
    await user.click(await within(nav()).findByRole('link', { name: unread('Réception', '3 non lus') }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/mail/${perso}/INBOX`));
    expect(
      within(nav())
        .getByRole('link', { name: unread('Réception', '3 non lus') })
        .getAttribute('aria-current'),
    ).toBe('page');
    expect(
      within(nav())
        .getByRole('link', { name: unread('Toutes les boîtes', '12 non lus') })
        .getAttribute('aria-current'),
    ).toBeNull();
    expect(screen.getByRole('region', { name: 'Liste des mails' })).toBeTruthy();
  });

  it('keeps the account of the current folder open', async () => {
    const gmail = fx.accounts[2]?.id as string;
    await renderApp(`/mail/${gmail}/INBOX`);
    expect(
      await within(nav()).findByRole('button', { name: unread('Gmail', '5 non lus'), expanded: true }),
    ).toBeTruthy();
  });

  it('opens the add-account flow instead of an empty sidebar when there is no account', async () => {
    server.use(http.get('*/api/accounts', () => HttpResponse.json([])));
    await renderApp('/mail');
    // The first run starts with the welcome step, then goes on to the account form.
    expect(await screen.findByRole('heading', { name: 'Bienvenue sur Plimail' })).toBeTruthy();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Ajouter un compte mail' }));
    expect(await screen.findByRole('heading', { name: 'Ajoutez votre première boîte mail' })).toBeTruthy();
  });

  it('says when accounts cannot be loaded', async () => {
    server.use(http.get('*/api/accounts', () => HttpResponse.json({ error: 'boom' }, { status: 500 })));
    await renderApp('/mail');
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Impossible de charger les comptes.');
    expect(within(alert).getByRole('button', { name: 'Réessayer' })).toBeTruthy();
  });
});

describe('upcoming', () => {
  afterEach(() => resetPreferences());

  it('lists the next events with their day and time', async () => {
    await renderApp('/mail');
    const region = screen.getByRole('region', { name: 'À venir' });
    const items = await within(region).findAllByRole('listitem');
    expect(items.map((li) => li.textContent)).toEqual([
      'Point shadow runDemain, 10:00',
      'DentisteJeudi, 14:30',
    ]);
  });

  it('lists one calendar when the menu in its header says so, and keeps the choice', async () => {
    const user = userEvent.setup();
    await renderApp('/mail');
    const region = screen.getByRole('region', { name: 'À venir' });
    await within(region).findAllByRole('listitem');
    await user.click(within(region).getByRole('button', { name: 'Agendas de la tuile « À venir »' }));
    const menu = await screen.findByRole('menu', { name: 'Agendas de la tuile « À venir »' });
    expect(
      within(menu)
        .getAllByRole('menuitemradio')
        .map((i) => i.textContent),
    ).toEqual(['Tous les agendas', 'Perso', 'selfhostr', 'Famille', 'Jours fériés', 'Masquer']);
    await user.click(within(menu).getByRole('menuitemradio', { name: 'selfhostr' }));
    await waitFor(() =>
      expect(
        within(region)
          .getAllByRole('listitem')
          .map((li) => li.textContent),
      ).toEqual(['DentisteJeudi, 14:30']),
    );
    const prefs = await api.call(route('auth.getPreferences'), {});
    expect(prefs.upcomingCalendarId).toBe(fx.calendars[1]?.id);
  });

  it('is on by default', async () => {
    await renderApp('/mail');
    expect(screen.getByRole('region', { name: 'À venir' })).toBeTruthy();
  });

  it('goes away when the preference says so', async () => {
    await api.call(route('auth.patchPreferences'), { body: { upcomingEnabled: false } });
    await renderApp('/mail');
    await screen.findByRole('navigation', { name: 'Boîtes aux lettres' });
    await screen.findByRole('button', { name: /^Noé ?Profil et réglages$/ });
    expect(screen.queryByRole('region', { name: 'À venir' })).toBeNull();
  });

  it('hides itself from its own menu', async () => {
    const user = userEvent.setup();
    await renderApp('/mail');
    const region = screen.getByRole('region', { name: 'À venir' });
    await user.click(await within(region).findByRole('button', { name: 'Agendas de la tuile « À venir »' }));
    await user.click(await screen.findByRole('menuitemradio', { name: 'Masquer' }));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'À venir' })).toBeNull());
    const prefs = await api.call(route('auth.getPreferences'), {});
    expect(prefs.upcomingEnabled).toBe(false);
  });

  it('collapses', async () => {
    const user = userEvent.setup();
    await renderApp('/mail');
    const region = screen.getByRole('region', { name: 'À venir' });
    await within(region).findAllByRole('listitem');
    await user.click(within(region).getByRole('button', { name: 'À venir' }));
    expect(within(region).queryAllByRole('listitem')).toHaveLength(0);
  });

  it('says when the week is empty', async () => {
    server.use(http.get('*/api/calendar/events', () => HttpResponse.json({ events: [] })));
    await renderApp('/mail');
    const region = screen.getByRole('region', { name: 'À venir' });
    expect(await within(region).findByText('Rien cette semaine.')).toBeTruthy();
  });
});

describe('bottom bar', () => {
  it('shows the profile menu and the apps, Contacts among them, with the current one marked', async () => {
    await renderApp('/mail');
    const profile = await screen.findByRole('button', { name: /^Noé ?Profil et réglages$/ });
    expect(profile.textContent).toContain('NNoé');
    // Discussions shows once `chat.me` says the user is in an organisation (the mock's is).
    await waitFor(() =>
      expect(
        within(screen.getByRole('navigation', { name: 'Applications' })).getAllByRole('link'),
      ).toHaveLength(5),
    );
    // The mock's unread counters add up to 8 (`unreadTotal` of chat.me), said in the icon's name.
    await screen.findByRole('link', { name: 'Discussions, 8 messages non lus' });
    const apps = within(screen.getByRole('navigation', { name: 'Applications' })).getAllByRole('link');
    expect(apps.map((a) => [a.getAttribute('aria-label'), a.getAttribute('aria-current')])).toEqual([
      ['Courrier', 'page'],
      ['Discussions, 8 messages non lus', null],
      ['Agenda', null],
      ['Contacts', null],
      ['Tâches', null],
    ]);
  });

  it('opens the contacts from their icon in the bar, which is then the current one', async () => {
    const user = userEvent.setup();
    noChat();
    const { router } = await renderApp('/mail');
    const nav = await screen.findByRole('navigation', { name: 'Applications' });
    await user.click(within(nav).getByRole('link', { name: 'Contacts' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/contacts'));
    expect(within(nav).getByRole('link', { name: 'Contacts' }).getAttribute('aria-current')).toBe('page');
  });

  it('puts the unread total of the chat on the Discussions icon as a badge', async () => {
    await renderApp('/mail');
    const link = await screen.findByRole('link', { name: /^Discussions, / });
    const badge = link.parentElement?.querySelector('[data-chat-badge]');
    expect(badge?.textContent).toBe('8');
  });

  it('shows no badge on the Discussions icon when nothing is unread', async () => {
    server.use(
      http.get(`*${route('chat.me').path}`, () =>
        HttpResponse.json({
          org: { id: fx.id(7000), name: 'Atelier Martin' },
          role: 'member',
          userId: fx.me.id,
          features: { gifs: false, maxAttachmentBytes: 1000 },
          unreadTotal: 0,
        }),
      ),
    );
    await renderApp('/mail');
    const link = await screen.findByRole('link', { name: 'Discussions' });
    expect(link.parentElement?.querySelector('[data-chat-badge]')).toBeNull();
  });

  it('shows no Discussions to a user in no organisation', async () => {
    (globalThis as { __mockNoChat?: boolean }).__mockNoChat = true;
    try {
      await renderApp('/mail');
      await screen.findByRole('button', { name: /^Noé ?Profil et réglages$/ });
      // Long enough for `chat.me` to have answered.
      await new Promise((r) => setTimeout(r, 300));
      const apps = within(screen.getByRole('navigation', { name: 'Applications' })).getAllByRole('link');
      expect(apps.map((a) => a.getAttribute('aria-label'))).toEqual(['Courrier', 'Agenda', 'Tâches']);
    } finally {
      (globalThis as { __mockNoChat?: boolean }).__mockNoChat = false;
    }
  });

  it('switches app: the left column follows', async () => {
    const user = userEvent.setup();
    const { router } = await renderApp('/mail');
    await user.click(screen.getByRole('link', { name: 'Agenda' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/calendar'));
    // The agenda's code is its own chunk: the screen shows once it has loaded.
    await waitFor(() => expect(screen.getByRole('heading', { level: 1 }).textContent).toMatch(/ \d{4}$/));
    expect(screen.getByRole('button', { name: 'Nouvel événement' })).toBeTruthy();
    expect(screen.queryByRole('navigation', { name: 'Boîtes aux lettres' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'À venir' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Agenda' }).getAttribute('aria-current')).toBe('page');
    expect(screen.getByRole('heading', { level: 1 }).textContent).toMatch(/ \d{4}$/); // the week shown
  });

  it('is the one place of the chat status on every page, the photo on the Messagerie only: the avatar shows the status, the menu sets it', async () => {
    const user = userEvent.setup();
    for (const [path, shown] of [
      ['/mail', 'En ligne'],
      ['/calendar', 'Absent'],
    ] as const) {
      const { unmount } = await renderApp(path);
      await chatProfileReady();
      const profile = await screen.findByRole('button', { name: /^Noé ?Profil et réglages$/ });
      // The avatar carries the status dot of what the user shows; the initial stands in for the photo.
      expect(within(profile).getByRole('img', { name: shown, hidden: true })).toBeTruthy();
      await user.click(profile);
      const menu = await screen.findByRole('menu');
      const dialog = screen.getByRole('dialog', { name: /Profil et réglages/ });
      // The photo belongs to the Messagerie: here the head has the initials and no pencil.
      expect(within(dialog).queryByRole('button', { name: 'Modifier la photo' })).toBeNull();
      expect(within(dialog).getByRole('button', { name: 'Définir un statut personnalisé' })).toBeTruthy();
      await expandStatus(user);
      expect(
        within(menu)
          .getAllByRole('menuitemradio')
          .map((i) => i.textContent),
      ).toEqual([
        `Automatique${shown === 'En ligne' ? ' · En ligne' : ''}`,
        'En ligne',
        'Absent',
        'Ne pas déranger',
        'Hors ligne',
      ]);
      expect(
        within(menu).getByRole('menuitemcheckbox', { name: 'Ne pas déranger pendant mes événements' }),
      ).toBeTruthy();
      // The usual pages stay below.
      for (const name of ['Réglages', 'Contacts', 'Aide', 'Se déconnecter'])
        expect(within(menu).getByRole('menuitem', { name })).toBeTruthy();
      // The status chosen on the first page is the one the second shows.
      if (shown === 'En ligne') await user.click(within(menu).getByRole('menuitemradio', { name: 'Absent' }));
      else await user.keyboard('{Escape}');
      await waitFor(() =>
        expect(
          within(screen.getByRole('button', { name: /^Noé ?Profil et réglages$/, hidden: true })).getByRole(
            'img',
            { name: 'Absent', hidden: true },
          ),
        ).toBeTruthy(),
      );
      unmount();
    }
  });

  it('opens the profile dialog from « Définir un statut personnalisé »', async () => {
    const user = userEvent.setup();
    await renderApp('/mail');
    await chatProfileReady();
    await user.click(await screen.findByRole('button', { name: /^Noé ?Profil et réglages$/ }));
    await user.click(await screen.findByRole('button', { name: 'Définir un statut personnalisé' }));
    const dialog = await screen.findByRole('dialog', { name: 'Modifier le profil' });
    expect(within(dialog).getByText('Statut personnalisé')).toBeTruthy();
  });

  it('has no status block at the foot of the Discussions column', async () => {
    await renderApp('/chat');
    const nav = await screen.findByRole('navigation', { name: 'Discussions de l’organisation' });
    expect(within(nav).queryByRole('button', { name: /^Mon statut/ })).toBeNull();
    expect(screen.getAllByRole('button', { name: /Profil et réglages/ })).toHaveLength(1);
  });

  it('opens the contacts from the profile menu, which then shows as the current place', async () => {
    const user = userEvent.setup();
    noChat();
    const { router } = await renderApp('/mail');
    await user.click(await screen.findByRole('button', { name: /^Noé ?Profil et réglages$/ }));
    await user.click(await screen.findByRole('menuitem', { name: 'Contacts' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/contacts'));
  });

  it('opens the settings page from the profile', async () => {
    const user = userEvent.setup();
    noChat();
    const { router } = await renderApp('/mail');
    await user.click(await screen.findByRole('button', { name: /^Noé ?Profil et réglages$/ }));
    await user.click(await screen.findByRole('menuitem', { name: 'Réglages' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/settings/general'));
    expect(await screen.findByRole('heading', { level: 1, name: 'Général' })).toBeTruthy();
  });
});

describe('session', () => {
  it('shows the sign-in page on 401', async () => {
    server.use(
      http.get('*/api/auth/me', () => HttpResponse.json({ error: 'Not authenticated' }, { status: 401 })),
    );
    await renderApp('/mail');
    expect(await screen.findByRole('heading', { level: 1, name: 'Connexion' })).toBeTruthy();
    expect(screen.queryByRole('navigation', { name: 'Boîtes aux lettres' })).toBeNull();
  });

  it('shows the locked page on 423', async () => {
    server.use(
      http.get('*/api/auth/me', () => HttpResponse.json({ error: 'Locked', locked: true }, { status: 423 })),
    );
    await renderApp('/mail');
    expect(await screen.findByRole('heading', { level: 1, name: 'Session verrouillée' })).toBeTruthy();
  });
});

describe('routing', () => {
  it('redirects / to /mail', async () => {
    const { router } = await renderApp('/');
    await waitFor(() => expect(router.state.location.pathname).toBe('/mail'));
  });

  it('maps a path to its app', () => {
    expect(
      ['/mail', '/mail/a/b', '/calendar', '/contacts/x', '/tasks', '/settings', '/nope'].map(appOf),
    ).toEqual(['mail', 'mail', 'calendar', 'contacts', 'tasks', 'settings', 'mail']);
  });
});
