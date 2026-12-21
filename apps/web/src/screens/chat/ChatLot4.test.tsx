// The chat's last server batch on the screen, against the mock server (mocks/chat.ts): the « Activer » bar and
// the state of the browser's push, the profile dialog (custom status, job title, name), what the chat shows of
// them, and who may manage a team.
import { route } from '@plimail/client';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setMyChatRole } from '../../mocks/chat.ts';
import { server } from '../../mocks/server.ts';
import {
  notificationsHandlers,
  notificationsMock,
  resetNotificationsMocks,
} from '../../mocks/settings/notifications.ts';
import {
  browserPushEnv,
  type PushEnv,
  type PushSub,
  setPushEnv,
} from '../../settings/notifications/pushEnv.ts';
import { chatProfileReady } from '../../test/chatProfile.ts';
import { renderApp } from '../../test/renderApp.tsx';

const SUPPORT = '00000000-0000-4000-8000-000000007101';
const GENERAL = '00000000-0000-4000-8000-000000007102';
const DM_CLAIRE = '00000000-0000-4000-8000-000000007201';
const PROFILE = /^Noé ?Profil et réglages$/;

const sub: PushSub = { endpoint: 'https://push.example.test/abc', keys: { p256dh: 'p-key', auth: 'a-key' } };

function fakePush(permission: NotificationPermission, subscribed = false) {
  const state = { permission, sub: subscribed ? sub : null };
  const env: PushEnv = {
    supported: () => true,
    permission: () => state.permission,
    requestPermission: async () => {
      state.permission = 'granted';
      return 'granted';
    },
    current: async () => state.sub,
    subscribe: async () => {
      state.sub = sub;
      return sub;
    },
    unsubscribe: async () => {
      state.sub = null;
    },
  };
  setPushEnv(env);
  return state;
}

beforeEach(() => {
  server.use(...notificationsHandlers);
  resetNotificationsMocks();
  window.localStorage.clear();
});
afterEach(() => {
  setPushEnv(browserPushEnv);
  window.localStorage.clear();
});

const BAR = 'Recevoir les notifications de la messagerie sur cet ordinateur';

describe('the « Activer » bar of the chat', () => {
  it('offers the notifications while the browser is not subscribed, asks the permission and subscribes it', async () => {
    const state = fakePush('default');
    const user = userEvent.setup();
    await renderApp(`/chat?c=${GENERAL}`);
    const bar = await screen.findByRole('region', { name: 'Notifications de la messagerie' });
    expect(within(bar).getByText(BAR)).toBeTruthy();
    await user.click(within(bar).getByRole('button', { name: 'Activer' }));
    await waitFor(() => expect(screen.queryByText(BAR)).toBeNull());
    expect(state.permission).toBe('granted');
    expect(notificationsMock.subscribes).toEqual([sub]);
  });

  it('is offered to a browser that allowed notifications but holds no subscription', async () => {
    fakePush('granted', false);
    await renderApp(`/chat?c=${GENERAL}`);
    expect(await screen.findByText(BAR)).toBeTruthy();
  });

  it('is not shown once subscribed, when the browser blocks the notifications, or when it has no push', async () => {
    for (const setup of [() => fakePush('granted', true), () => fakePush('denied'), () => undefined]) {
      setup();
      const { unmount } = await renderApp(`/chat?c=${GENERAL}`);
      await screen.findByRole('heading', { level: 1, name: 'général' });
      await chatProfileReady();
      expect(screen.queryByText(BAR)).toBeNull();
      unmount();
      cleanup();
    }
  });

  it('goes away for good on « Pas maintenant », and the avatar menu still offers it', async () => {
    const state = fakePush('default');
    const user = userEvent.setup();
    const first = await renderApp(`/chat?c=${GENERAL}`);
    await user.click(await screen.findByRole('button', { name: 'Pas maintenant' }));
    expect(screen.queryByText(BAR)).toBeNull();
    first.unmount();
    await renderApp(`/chat?c=${GENERAL}`);
    await chatProfileReady();
    expect(screen.queryByText(BAR)).toBeNull();
    await user.click(await screen.findByRole('button', { name: PROFILE }));
    await user.click(
      await screen.findByRole('menuitem', { name: 'Activer les notifications de la messagerie' }),
    );
    await waitFor(() => expect(notificationsMock.subscribes).toEqual([sub]));
    expect(state.permission).toBe('granted');
  });

  it('says so when the server has no push keys', async () => {
    fakePush('default');
    notificationsMock.vapidMissing = true;
    const user = userEvent.setup();
    await renderApp(`/chat?c=${GENERAL}`);
    await user.click(await screen.findByRole('button', { name: 'Activer' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/pas configuré sur ce serveur/);
    expect(notificationsMock.subscribes).toEqual([]);
  });
});

/** The (i) tips open on hover: hover them one by one until the text shows. */
async function tipShows(user: ReturnType<typeof userEvent.setup>, text: RegExp) {
  for (const b of screen.getAllByRole('button', { name: 'Plus d’informations' })) {
    await user.hover(b);
    if (screen.queryByText(text)) return true;
  }
  return false;
}

describe('Réglages > Notifications, the state of this browser', () => {
  it('says not turned on, then on after « Activer »', async () => {
    fakePush('default');
    const user = userEvent.setup();
    await renderApp('/settings/notifications');
    expect(await screen.findByText('Non activées')).toBeTruthy();
    expect(await tipShows(user, /messages de la messagerie, même onglet fermé/)).toBe(true);
    await user.click(screen.getByRole('button', { name: 'Activer' }));
    expect(await screen.findByText('Activées')).toBeTruthy();
    expect(await tipShows(user, /Ce navigateur est prévenu des nouveaux mails/)).toBe(true);
  });

  it('says blocked by the browser, and why nothing arrives', async () => {
    fakePush('denied');
    const user = userEvent.setup();
    await renderApp('/settings/notifications');
    expect(await screen.findByText('Bloquées par le navigateur')).toBeTruthy();
    expect(await tipShows(user, /rien n'arrivera tant qu'elles sont bloquées/)).toBe(true);
  });
});

async function openProfile() {
  const user = userEvent.setup();
  await renderApp(`/chat?c=${SUPPORT}`);
  await chatProfileReady();
  await user.click(await screen.findByRole('button', { name: PROFILE }));
  await user.click(await screen.findByRole('button', { name: 'Définir un statut personnalisé' }));
  const dialog = await screen.findByRole('dialog', { name: 'Modifier le profil' });
  return { user, dialog };
}

/** What chat.updateProfile and auth.updateProfile were asked, in order. */
function recordWrites() {
  const writes: { path: string; body: unknown }[] = [];
  server.events.on('request:start', async ({ request }) => {
    const path = new URL(request.url).pathname;
    if (request.method === 'PATCH' && (path === '/api/chat/profile' || path === '/api/auth/profile'))
      writes.push({ path, body: await request.clone().json() });
  });
  return writes;
}
afterEach(() => server.events.removeAllListeners());

describe('the profile dialog', () => {
  it('sets the status with its emoji, text and end, the job title and the name, and shows them', async () => {
    const writes = recordWrites();
    const { user, dialog } = await openProfile();
    expect((within(dialog).getByLabelText('Nom affiché') as HTMLInputElement).value).toBe('Noé');
    await user.type(within(dialog).getByLabelText('Fonction'), 'Gérant de l’atelier');
    await user.click(within(dialog).getByRole('button', { name: 'Emoji : 🏖️' }));
    await user.type(within(dialog).getByLabelText('Texte du statut'), 'En vacances');
    await user.selectOptions(within(dialog).getByLabelText('Effacer le statut'), 'Dans 1 heure');
    const name = within(dialog).getByLabelText('Nom affiché');
    await user.clear(name);
    await user.type(name, 'Noé L.');
    const before = Date.now();
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Modifier le profil' })).toBeNull());
    expect(writes).toHaveLength(2);
    const chat = writes[0]?.body as {
      customStatus: { text: string; emoji: string; expiresAt: string };
      jobTitle: string;
    };
    expect(writes[0]?.path).toBe('/api/chat/profile');
    expect(chat.jobTitle).toBe('Gérant de l’atelier');
    expect(chat.customStatus).toMatchObject({ text: 'En vacances', emoji: '🏖️' });
    expect(Date.parse(chat.customStatus.expiresAt) - before).toBeGreaterThan(3_590_000);
    expect(Date.parse(chat.customStatus.expiresAt) - before).toBeLessThan(3_610_000);
    expect(writes[1]).toEqual({ path: '/api/auth/profile', body: { displayName: 'Noé L.' } });
    // The member list shows the job title and the status of the user.
    await waitFor(() => {
      const row = screen.getByText(/\(vous\)/).closest('li') as HTMLElement;
      expect(within(row).getByText('Gérant de l’atelier')).toBeTruthy();
      expect(within(row).getByText('🏖️ En vacances')).toBeTruthy();
    });
  });

  it('sends nothing when nothing changed', async () => {
    const writes = recordWrites();
    const { user, dialog } = await openProfile();
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Modifier le profil' })).toBeNull());
    expect(writes).toEqual([]);
  });

  it('offers the five ends, a date among them with the limits of a year, and clears the status', async () => {
    const writes = recordWrites();
    const { user, dialog } = await openProfile();
    const select = within(dialog).getByLabelText('Effacer le statut') as HTMLSelectElement;
    expect([...select.options].map((o) => o.textContent)).toEqual([
      'Ne pas effacer',
      'Dans 1 heure',
      'Aujourd’hui',
      'Cette semaine',
      'Date…',
    ]);
    expect(within(dialog).queryByLabelText('Date de fin')).toBeNull();
    await user.selectOptions(select, 'Date…');
    const date = within(dialog).getByLabelText('Date de fin') as HTMLInputElement;
    expect(date.min).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(date.max > date.min).toBe(true);
    await user.click(within(dialog).getByRole('button', { name: 'Emoji : 🏠' }));
    await user.type(within(dialog).getByLabelText('Texte du statut'), 'Télétravail');
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(writes).toHaveLength(1));
    const body = writes[0]?.body as { customStatus: { expiresAt: string } };
    const sent = body.customStatus;
    expect(new Date(sent.expiresAt).getHours()).toBe(23);
    // Back in the dialog, the status can be cleared altogether.
    await user.click(await screen.findByRole('button', { name: PROFILE }));
    await user.click(await screen.findByRole('button', { name: /Télétravail/ }));
    const again = await screen.findByRole('dialog', { name: 'Modifier le profil' });
    expect((within(again).getByLabelText('Texte du statut') as HTMLInputElement).value).toBe('Télétravail');
    await user.click(within(again).getByRole('button', { name: 'Effacer le statut' }));
    await user.click(within(again).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(writes).toHaveLength(2));
    expect(writes[1]?.body).toEqual({ customStatus: null });
  });

  it('gives each 400 code of the contract its own message, and keeps the dialog open', async () => {
    const messages: Record<string, RegExp> = {
      chat_status_too_long: /statut est trop long/,
      chat_status_emoji_invalid: /un seul emoji/,
      chat_status_empty: /texte ou d’un emoji/,
      chat_status_expired: /dans le futur/,
      chat_status_expiry_too_far: /un an/,
      chat_job_title_too_long: /fonction est trop longue/,
      unknown_code: /n’a pas pu être enregistré/,
    };
    for (const [code, expected] of Object.entries(messages)) {
      server.use(
        http.patch(`*${route('chat.updateProfile').path}`, () =>
          HttpResponse.json({ error: 'refused', code }, { status: 400 }),
        ),
      );
      const { user, dialog } = await openProfile();
      await user.type(within(dialog).getByLabelText('Texte du statut'), 'x');
      await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
      expect((await within(dialog).findByRole('alert')).textContent).toMatch(expected);
      expect(screen.getByRole('dialog', { name: 'Modifier le profil' })).toBeTruthy();
      cleanup();
    }
  });

  it('counts the characters of the status and of the job title, and reports the server’s limit', async () => {
    const { user, dialog } = await openProfile();
    await user.type(within(dialog).getByLabelText('Fonction'), 'Gérant');
    expect(within(dialog).getByText('6 / 60')).toBeTruthy();
    await user.click(within(dialog).getByLabelText('Texte du statut'));
    await user.paste('a'.repeat(101));
    expect(within(dialog).getByText('101 / 100')).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    expect((await within(dialog).findByRole('alert')).textContent).toMatch(/statut est trop long/);
  });
});

describe('what the chat shows of a profile', () => {
  it('shows the job title and the status of the other person in the header of a direct message', async () => {
    await renderApp(`/chat?c=${DM_CLAIRE}`);
    const title = await screen.findByRole('heading', { level: 1, name: 'Claire Dubois' });
    const head = title.closest('header') as HTMLElement;
    await waitFor(() => expect(head.textContent).toMatch(/Comptable · 🏖️ En vacances/));
  });

  it('hides a status whose end is past, keeping the job title', async () => {
    server.use(
      http.get(`*${route('chat.conversationMembers').path}`, () =>
        HttpResponse.json({
          members: [
            {
              id: '00000000-0000-4000-8000-000000000903',
              username: 'claire',
              displayName: 'Claire Dubois',
              role: 'member',
              online: true,
              jobTitle: 'Comptable',
              customStatus: { text: 'En vacances', emoji: '🏖️', expiresAt: '2020-01-01T00:00:00.000Z' },
            },
          ],
        }),
      ),
    );
    await renderApp(`/chat?c=${SUPPORT}`);
    const aside = await screen.findByRole('complementary', { name: 'Détails de la discussion' });
    expect(await within(aside).findByText('Comptable')).toBeTruthy();
    expect(within(aside).queryByText(/En vacances/)).toBeNull();
  });

  it('lists the job title and the status of the members', async () => {
    await renderApp(`/chat?c=${SUPPORT}`);
    const aside = await screen.findByRole('complementary', { name: 'Détails de la discussion' });
    const claire = (await within(aside).findByText('Claire Dubois')).closest('li') as HTMLElement;
    expect(within(claire).getByText('Comptable')).toBeTruthy();
    expect(within(claire).getByText('🏖️ En vacances')).toBeTruthy();
    const theo = within(aside).getByText('Théo Rossier').closest('li') as HTMLElement;
    expect(within(theo).getByText('Gérant')).toBeTruthy();
    expect(within(theo).queryByText(/En vacances/)).toBeNull();
  });

  it('opens a card from the name of an author, with what they show', async () => {
    const user = userEvent.setup();
    await renderApp(`/chat?c=${GENERAL}`);
    await screen.findByText('Voici les photos du nouvel atelier.');
    const author = (await screen.findAllByRole('button', { name: 'Théo Rossier' }))[0] as HTMLElement;
    await user.click(author);
    const card = await screen.findByRole('dialog', { name: 'Théo Rossier' });
    expect(within(card).getByText('Gérant')).toBeTruthy();
    expect(within(card).getByText('En ligne')).toBeTruthy();
  });

  it('shows the user’s own job title and status in the avatar menu', async () => {
    const { user, dialog } = await openProfile();
    await user.type(within(dialog).getByLabelText('Fonction'), 'Gérant');
    await user.click(within(dialog).getByRole('button', { name: 'Emoji : ☕' }));
    await user.type(within(dialog).getByLabelText('Texte du statut'), 'Pause');
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Modifier le profil' })).toBeNull());
    await user.click(await screen.findByRole('button', { name: PROFILE }));
    const menu = await screen.findByRole('dialog', { name: /Profil et réglages/ });
    await waitFor(() => expect(within(menu).getByText('Gérant')).toBeTruthy());
    expect(within(menu).getByRole('button', { name: '☕ Pause' })).toBeTruthy();
  });
});

describe('who manages a team', () => {
  it('lets any member create a team, and puts them in it', async () => {
    setMyChatRole('member');
    const user = userEvent.setup();
    await renderApp(`/chat?c=${GENERAL}`);
    await user.click(await screen.findByRole('button', { name: 'Nouvelle équipe' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Nom de l’équipe'), 'achats');
    await user.click(within(dialog).getByRole('button', { name: 'Créer' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const nav = screen.getByRole('navigation', { name: 'Discussions de l’organisation' });
    expect(await within(nav).findByRole('link', { name: /achats/ })).toBeTruthy();
  });

  it('offers rename, members and delete to the creator and to an admin only', async () => {
    const user = userEvent.setup();
    const gear = async (id: string, heading: string) => {
      const { unmount } = await renderApp(`/chat?c=${id}`);
      await screen.findByRole('heading', { level: 1, name: heading });
      await screen.findByText(/\(vous\)/);
      await user.click(await screen.findByRole('button', { name: 'Réglages de l’équipe' }));
      const dialog = await screen.findByRole('dialog');
      const offered = within(dialog).queryByRole('button', { name: 'Modifier l’équipe' }) !== null;
      // The webhooks stay open to every member of the team.
      expect(within(dialog).getByText('Webhooks entrants')).toBeTruthy();
      unmount();
      cleanup();
      return offered;
    };
    // An admin manages every team.
    expect(await gear(GENERAL, 'général')).toBe(true);
    // A member manages the one they created (support) and not another's (général).
    setMyChatRole('member');
    expect(await gear(SUPPORT, 'support')).toBe(true);
    expect(await gear(GENERAL, 'général')).toBe(false);
  });

  it('keeps the members of the team when a creator who is not an admin renames it', async () => {
    setMyChatRole('member');
    const writes: unknown[] = [];
    server.events.on('request:start', async ({ request }) => {
      if (request.method === 'PATCH' && request.url.endsWith(`/api/chat/teams/${SUPPORT}`))
        writes.push(await request.clone().json());
    });
    const user = userEvent.setup();
    await renderApp(`/chat?c=${SUPPORT}`);
    await screen.findByRole('heading', { level: 1, name: 'support' });
    await user.click(await screen.findByRole('button', { name: 'Réglages de l’équipe' }));
    await user.click(await screen.findByRole('button', { name: 'Modifier l’équipe' }));
    const name = await screen.findByLabelText('Nom de l’équipe');
    await user.clear(name);
    await user.type(name, 'assistance');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(writes).toHaveLength(1));
    expect((writes[0] as { name: string; memberIds: string[] }).name).toBe('assistance');
    expect((writes[0] as { memberIds: string[] }).memberIds).toHaveLength(5);
  });

  it('says so when the server answers 403 chat_team_manager_required, on a change and on a deletion', async () => {
    server.use(
      http.patch(`*${route('chat.updateTeam').path}`, () =>
        HttpResponse.json({ error: 'no', code: 'chat_team_manager_required' }, { status: 403 }),
      ),
      http.delete(`*${route('chat.deleteTeam').path}`, () =>
        HttpResponse.json({ error: 'no', code: 'chat_team_manager_required' }, { status: 403 }),
      ),
    );
    const user = userEvent.setup();
    await renderApp(`/chat?c=${SUPPORT}`);
    await screen.findByRole('heading', { level: 1, name: 'support' });
    await user.click(await screen.findByRole('button', { name: 'Réglages de l’équipe' }));
    await user.click(await screen.findByRole('button', { name: 'Modifier l’équipe' }));
    await user.click(await screen.findByRole('button', { name: 'Enregistrer' }));
    const refused = /Seul le créateur de l’équipe ou un administrateur de l’organisation/;
    expect((await screen.findByText(refused)).textContent).toMatch(refused);
    await user.click(screen.getByRole('button', { name: 'Supprimer l’équipe' }));
    await user.click(
      await within(await screen.findByRole('alertdialog')).findByRole('button', { name: 'Supprimer' }),
    );
    expect(await within(screen.getByRole('alertdialog')).findByText(refused)).toBeTruthy();
  });
});
