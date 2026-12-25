import { route } from '@plimail/client';
import { screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../app/api.ts';
import * as fx from '../mocks/fixtures.ts';
import { resetPreferences } from '../mocks/handlers.ts';
import { server } from '../mocks/server.ts';
import { chatProfileReady, noChat } from '../test/chatProfile.ts';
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
    // The arrow is part of its folder's row (drawn at the right, out of the flow): the row's background takes it in.
    const projets = fold.closest('[data-folder-drop]') as HTMLElement;
    expect(projets.dataset.folderDrop).toBe('Projets');
    expect(fold.nextElementSibling?.textContent).toContain('Projets');
    await user.click(fold);
    expect(within(nav()).queryByRole('link', { name: /^Copropriété/ })).toBeNull();
    expect(JSON.parse(localStorage.getItem('plimail.folders.collapsed') ?? '[]')).toEqual([
      `${asso}:Projets`,
    ]);
    await user.click(within(nav()).getByRole('button', { name: 'Déplier Projets' }));
    expect(within(nav()).getByRole('link', { name: 'Rénovation' })).toBeTruthy();
    localStorage.clear();
  });

  it("puts every arrow on the right: the account's thicker than a folder's, the slot reserved for the rest", async () => {
    const user = userEvent.setup();
    localStorage.clear();
    await renderApp(`/mail/${asso}/INBOX`);
    const fold = await within(nav()).findByRole('button', { name: 'Replier Projets' });
    // The account: its name comes first, the arrow is the last thing of the row's button.
    const account = within(nav()).getByRole('button', { name: /^Association/ });
    expect(account.getAttribute('aria-expanded')).toBe('true');
    expect(account.firstElementChild?.tagName).not.toBe('svg');
    const accountArrow = account.lastElementChild as SVGElement;
    expect(accountArrow.tagName.toLowerCase()).toBe('svg');
    // A folder's arrow is its own button with its label and state, and the same 16 px size.
    const folderArrow = fold.querySelector('svg') as SVGElement;
    expect(fold.getAttribute('aria-expanded')).toBe('true');
    expect(accountArrow.getAttribute('width')).toBe('16');
    expect(folderArrow.getAttribute('width')).toBe('16');
    expect(Number(accountArrow.getAttribute('stroke-width'))).toBeGreaterThan(
      Number(folderArrow.getAttribute('stroke-width')) + 0.5,
    );
    // The row of a folder without subfolders has no arrow and no empty placeholder in front: its link is the
    // row's first child, and its padding keeps the arrow's place so the counts line up.
    const inbox = within(nav())
      .getAllByRole('link', { name: /^Réception/ })
      .map((l) => l.closest('[data-folder-drop]') as HTMLElement)
      .find((r) => r.dataset.folderDrop === 'INBOX') as HTMLElement;
    expect(inbox.querySelector('button[aria-expanded]')).toBeNull();
    expect(inbox.firstElementChild?.querySelector('a')).toBeTruthy();
    // The arrow folds; the click does not open the folder.
    const here = window.location.pathname;
    await user.click(fold);
    expect(fold.getAttribute('aria-expanded')).toBe('false');
    expect(window.location.pathname).toBe(here);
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

describe('rail', () => {
  const mailUnread = fx.unreadCounts.total;

  it('shows the round profile avatar and the apps, with the current one marked', async () => {
    await renderApp('/mail');
    const profile = await screen.findByRole('button', { name: /^Noé ?Profil et réglages$/ });
    // The avatar alone is drawn: the name is only said (visually hidden), it is not written beside it.
    expect(profile.querySelector('[aria-hidden="true"]')?.textContent).toBe('N');
    // The initial sits on the neutral ground: the colour of the user is for the Messagerie.
    await waitFor(() =>
      expect(profile.querySelector('[aria-hidden="true"]')?.getAttribute('style')).toBeNull(),
    );
    // Messagerie shows once `chat.me` says the user is in an organisation (the mock's is).
    await waitFor(() =>
      expect(
        within(screen.getByRole('navigation', { name: 'Applications' })).getAllByRole('link'),
      ).toHaveLength(4),
    );
    // The mock's unread counters add up to 8 (`unreadTotal` of chat.me), said in the icon's name.
    await screen.findByRole('link', { name: 'Messagerie, 8 messages non lus' });
    const apps = within(screen.getByRole('navigation', { name: 'Applications' })).getAllByRole('link');
    expect(apps.map((a) => [a.getAttribute('aria-label'), a.getAttribute('aria-current')])).toEqual([
      [`Courrier, ${mailUnread} messages non lus`, 'page'],
      ['Messagerie, 8 messages non lus', null],
      ['Agenda', null],
      ['Contacts', null],
    ]);
  });

  it('has a Contacts icon under the calendar, active on its page, and none in the profile menu', async () => {
    const user = userEvent.setup();
    noChat();
    const { router } = await renderApp('/mail');
    const nav = await screen.findByRole('navigation', { name: 'Applications' });
    const links = within(nav)
      .getAllByRole('link')
      .map((l) => l.getAttribute('aria-label'));
    expect(links.indexOf('Contacts')).toBe(links.indexOf('Agenda') + 1);
    await user.click(await screen.findByRole('button', { name: /^Noé ?Profil et réglages$/ }));
    expect(screen.queryByRole('menuitem', { name: 'Contacts' })).toBeNull();
    await user.keyboard('{Escape}');
    await user.click(within(nav).getByRole('link', { name: 'Contacts' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/contacts'));
    expect(within(nav).getByRole('link', { name: 'Contacts' }).getAttribute('aria-current')).toBe('page');
  });

  it('says the name of an icon in a tooltip on keyboard focus', async () => {
    const user = userEvent.setup();
    noChat();
    await renderApp('/mail');
    const nav = await screen.findByRole('navigation', { name: 'Applications' });
    // The skip link, then the rail comes before the column: its first icon is the next stop.
    await user.tab();
    await user.tab();
    expect(document.activeElement).toBe(within(nav).getByRole('link', { name: /^Courrier, / }));
    expect((await screen.findByRole('tooltip')).textContent).toBe('Courrier');
  });

  it('puts the unread mail of the inboxes on the mail icon, on every screen', async () => {
    await renderApp('/chat');
    const link = await screen.findByRole('link', { name: `Courrier, ${mailUnread} messages non lus` });
    expect(link.parentElement?.querySelector('[data-mail-badge]')?.textContent).toBe(
      mailUnread > 99 ? '99+' : String(mailUnread),
    );
  });

  it('shows no badge on the mail icon when nothing is unread', async () => {
    server.use(
      http.get(`*${route('mail.unreadCounts').path}`, () =>
        HttpResponse.json({ ...fx.unreadCounts, total: 0 }),
      ),
    );
    await renderApp('/mail');
    const link = await screen.findByRole('link', { name: 'Courrier' });
    expect(link.parentElement?.querySelector('[data-mail-badge]')).toBeNull();
  });

  it('puts the unread total of the chat on the Messagerie icon as a badge', async () => {
    await renderApp('/mail');
    const link = await screen.findByRole('link', { name: /^Messagerie, / });
    const badge = link.parentElement?.querySelector('[data-chat-badge]');
    expect(badge?.textContent).toBe('8');
  });

  it('shows no badge on the Messagerie icon when nothing is unread', async () => {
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
    const link = await screen.findByRole('link', { name: 'Messagerie' });
    expect(link.parentElement?.querySelector('[data-chat-badge]')).toBeNull();
  });

  it('shows no Messagerie to a user in no organisation', async () => {
    (globalThis as { __mockNoChat?: boolean }).__mockNoChat = true;
    try {
      await renderApp('/mail');
      await screen.findByRole('button', { name: /^Noé ?Profil et réglages$/ });
      // Long enough for `chat.me` to have answered.
      await new Promise((r) => setTimeout(r, 300));
      const apps = within(screen.getByRole('navigation', { name: 'Applications' })).getAllByRole('link');
      expect(apps.map((a) => a.getAttribute('aria-label'))).toEqual([
        `Courrier, ${mailUnread} messages non lus`,
        'Agenda',
        'Contacts',
      ]);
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

  it('shows no status outside the Messagerie, on the avatar or in the menu', async () => {
    const user = userEvent.setup();
    for (const path of ['/mail', '/calendar', '/contacts']) {
      const { unmount } = await renderApp(path);
      // The user is in an organisation: the Messagerie icon says it is known.
      await screen.findByRole('link', { name: /^Messagerie/ });
      const profile = await screen.findByRole('button', { name: /^Noé ?Profil et réglages$/ });
      expect(profile.querySelector('[data-status]')).toBeNull();
      await user.click(profile);
      const menu = await screen.findByRole('menu');
      expect(
        within(menu)
          .getAllByRole('menuitem')
          .map((i) => i.textContent),
      ).toEqual(['Réglages', 'Se déconnecter']);
      unmount();
    }
    const { unmount } = await renderApp('/chat');
    await chatProfileReady();
    const profile = await screen.findByRole('button', { name: /^Noé ?Profil et réglages$/ });
    expect(profile.querySelector('[data-status]')).toBeTruthy();
    unmount();
  });

  it('has the assistant under the apps, then the profile last', async () => {
    await renderApp('/mail');
    await screen.findByRole('link', { name: /^Messagerie/ });
    const nav = screen.getByRole('navigation', { name: 'Applications' });
    const names = [...nav.querySelectorAll('a, button')].map((e) => e.getAttribute('aria-label'));
    expect(names.at(-2)).toBe('Assistant');
    expect(names.at(-3)).toBe('Contacts');
    expect(nav.querySelectorAll('a, button').item(names.length - 1).textContent).toMatch(
      /Profil et réglages/,
    );
  });

  it('sets the theme from the profile menu, as Réglages does', async () => {
    const user = userEvent.setup();
    noChat();
    await renderApp('/mail');
    await user.click(await screen.findByRole('button', { name: /^Noé ?Profil et réglages$/ }));
    const dark = await screen.findByRole('menuitemradio', { name: 'Sombre' });
    expect(dark.getAttribute('aria-checked')).toBe('true');
    await user.click(screen.getByRole('menuitemradio', { name: 'Clair' }));
    await waitFor(async () =>
      expect((await api.call(route('auth.getPreferences'), {})).theme).toMatch(/light/),
    );
    expect(document.documentElement.dataset.theme).toBe('light');
    // The menu stays open: the three choices are the way to try them.
    expect(screen.getByRole('menu')).toBeTruthy();
  });

  it('has no status block at the foot of the Messagerie column', async () => {
    await renderApp('/chat');
    const nav = await screen.findByRole('navigation', { name: 'Messagerie de l’organisation' });
    expect(within(nav).queryByRole('button', { name: /^Mon statut/ })).toBeNull();
    expect(screen.getAllByRole('button', { name: /Profil et réglages/ })).toHaveLength(1);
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
    expect(['/mail', '/mail/a/b', '/calendar', '/contacts/x', '/settings', '/nope'].map(appOf)).toEqual([
      'mail',
      'mail',
      'calendar',
      'contacts',
      'settings',
      'mail',
    ]);
  });
});
