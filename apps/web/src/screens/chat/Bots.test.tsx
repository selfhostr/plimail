// The bots of the team chat on the screen, against the mock server (mocks/chat.ts, mocks/chatBots.ts): the bot
// channel in the list, its messages and its completion, the notice of a command typed elsewhere, the administration,
// and a bot's tile in a voice room.
import { act, cleanup, configure, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BOT_CHANNEL_ID, DJ_ID } from '../../mocks/botsData.ts';
import { resetChat, setMyChatRole } from '../../mocks/chat.ts';
import { mockBots } from '../../mocks/chatBots.ts';
import { mockRooms } from '../../mocks/chatRooms.ts';
import * as fx from '../../mocks/fixtures.ts';
import { leave, setEngineFactory } from '../../rooms/controller.ts';
import { createFakeEngine } from '../../rooms/fakeEngine.ts';
import { settingsPage } from '../../test/dialogs.ts';
import { renderApp } from '../../test/renderApp.tsx';

// The whole app and its lazy pages load in these tests: a second is not enough on a busy machine.
configure({ asyncUtilTimeout: 5000 });

const SUPPORT = fx.id(7101);
const ATELIER = fx.id(7101);
const flag = globalThis as { __mockWithBots?: boolean };

beforeEach(() => {
  localStorage.clear();
  flag.__mockWithBots = true;
  resetChat();
  mockBots.reset();
  mockRooms.reset();
  setEngineFactory(async () => createFakeEngine());
});
afterEach(() => {
  act(() => leave());
  cleanup();
  localStorage.clear();
  delete flag.__mockWithBots;
  resetChat();
  setMyChatRole('admin');
  mockRooms.reset();
});

/** The composer, once the bots are known (a command typed before they are is just sent). */
async function field() {
  await screen.findByRole('link', { name: /djsnake/ });
  return screen.findByRole('textbox', { name: /Écrire/ });
}

describe('the bot channel', () => {
  it('is reached from each bot, listed among the people with its tag, and is no team', async () => {
    await renderApp('/chat');
    const people = await screen.findByRole('list', { name: 'Personnes' });
    const link = await within(people).findByRole('link', { name: /djsnake/ });
    expect(link.getAttribute('href')).toContain(BOT_CHANNEL_ID);
    expect(within(link).getByText('Bot')).toBeTruthy();
    expect(within(link).queryByText(/^\d+$/)).toBeNull();
    expect(within(people).getByRole('link', { name: /quizz/ }).getAttribute('href')).toContain(
      BOT_CHANNEL_ID,
    );
    // Last in the list, after every person.
    await waitFor(() => expect(within(people).getAllByRole('button').length).toBeGreaterThan(0));
    const rows = within(people).getAllByRole('listitem');
    expect(rows.slice(-2).every((row) => within(row).queryByText('Bot'))).toBe(true);
    const teams = screen.getByRole('list', { name: 'Salons' });
    expect(within(teams).getByRole('link', { name: /général/ })).toBeTruthy();
    expect(within(teams).queryByRole('link', { name: /bots|djsnake/ })).toBeNull();
  });

  it('shows the messages of a bot with a Bot badge and its card, and edits them in place', async () => {
    await renderApp(`/chat?c=${BOT_CHANNEL_ID}`);
    await screen.findByRole('heading', { level: 1, name: 'bots' });
    const reply = (await screen.findByText('Lecture lancée.')).closest('article') as HTMLElement;
    expect(within(reply).getByText('Bot')).toBeTruthy();
    expect(within(reply).getByText('Around the World')).toBeTruthy();
    const node = screen.getByText('Lecture lancée.');
    const id = mockBots.say('Titre : Veridis Quo', null);
    expect(id).toBeTruthy();
    await screen.findByText('Titre : Veridis Quo');
    act(() => {
      mockBots.edit('Titre : One More Time', null, id);
    });
    await screen.findByText('Titre : One More Time');
    expect(screen.queryByText('Titre : Veridis Quo')).toBeNull();
    // Edited, never marked as edited, and the other message was not rebuilt.
    expect(screen.queryByText('(modifié)')).toBeNull();
    expect(screen.getByText('Lecture lancée.')).toBe(node);
  });

  it('completes a command from its prefix with the keyboard, and shows usage and description', async () => {
    const user = userEvent.setup();
    await renderApp(`/chat?c=${BOT_CHANNEL_ID}`);
    const box = await field();
    await user.type(box, '!');
    const list = await screen.findByRole('listbox', { name: 'Commandes des bots' });
    const options = within(list).getAllByRole('option');
    expect(options.map((o) => o.querySelector('span')?.textContent)).toEqual([
      '!play',
      '!pause',
      '!skip',
      '!queue',
      '!volume',
      '!stop',
    ]);
    expect(within(list).getByText('<link or search>')).toBeTruthy();
    expect(within(list).getByText('Go to the next track')).toBeTruthy();
    await user.type(box, 'pa');
    expect(within(screen.getByRole('listbox')).getAllByRole('option')).toHaveLength(1);
    await user.keyboard('{Enter}');
    expect((box as HTMLTextAreaElement).value).toBe('!pause ');
    expect(screen.queryByRole('listbox', { name: 'Commandes des bots' })).toBeNull();
    // A listed bot's other prefix lists the other bot.
    await user.clear(box);
    await user.type(box, '?');
    expect(await screen.findByText('?quiz')).toBeTruthy();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('listbox', { name: 'Commandes des bots' })).toBeNull();
  });

  it('opens the help with every bot and its commands', async () => {
    const user = userEvent.setup();
    await renderApp(`/chat?c=${BOT_CHANNEL_ID}`);
    await user.click(await screen.findByRole('button', { name: 'Aide des commandes' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: 'djsnake' })).toBeTruthy();
    expect(within(dialog).getByRole('heading', { name: 'quizz' })).toBeTruthy();
    expect(within(dialog).getByText('!play')).toBeTruthy();
    expect(within(dialog).getByText('?score')).toBeTruthy();
  });

  it('answers a command a person typed in it', async () => {
    const user = userEvent.setup();
    await renderApp(`/chat?c=${BOT_CHANNEL_ID}`);
    const box = await field();
    // The drafts outlive a test, like they outlive a conversation switch.
    await user.clear(box);
    await user.type(box, '!play daft punk{Enter}');
    expect(await screen.findByText('daft punk', {}, { timeout: 3000 })).toBeTruthy();
  });
});

describe('a command typed elsewhere', () => {
  it('is not sent: the notice offers #bots (with the text) or sending anyway', async () => {
    const user = userEvent.setup();
    await renderApp(`/chat?c=${SUPPORT}`);
    const box = (await field()) as HTMLTextAreaElement;
    await user.type(box, '!skip{Enter}');
    const notice = await screen.findByRole('group', { name: 'Les commandes se tapent dans #bots' });
    expect(within(notice).getByRole('button', { name: 'Aller dans #bots' })).toBeTruthy();
    expect(box.value).toBe('!skip');
    expect(within(screen.getByRole('list', { name: '#support' })).queryByText('!skip')).toBeNull();
    // Editing the text takes the notice away; sending it again brings it back.
    await user.type(box, ' now');
    expect(screen.queryByRole('group', { name: /Les commandes/ })).toBeNull();
    await user.keyboard('{Enter}');
    await user.click(await screen.findByRole('button', { name: 'Aller dans #bots' }));
    await screen.findByRole('heading', { level: 1, name: 'bots' });
    await waitFor(async () => expect(((await field()) as HTMLTextAreaElement).value).toBe('!skip now'));
  });

  it('sends it here when asked to', async () => {
    const user = userEvent.setup();
    await renderApp(`/chat?c=${SUPPORT}`);
    await user.type(await field(), '!stop{Enter}');
    await user.click(await screen.findByRole('button', { name: 'Envoyer ici quand même' }));
    expect(await screen.findByText('!stop')).toBeTruthy();
    expect(screen.queryByRole('group', { name: /Les commandes/ })).toBeNull();
  });

  it('lets anything looser through: an unknown command, a prefix alone, a command inside a sentence', async () => {
    const user = userEvent.setup();
    await renderApp(`/chat?c=${SUPPORT}`);
    const box = await field();
    for (const text of ['!unknown', '! bonjour', 'dis !skip stp']) {
      await user.type(box, `${text}{Enter}`);
      expect(await screen.findByText(text)).toBeTruthy();
    }
    expect(screen.queryByRole('group', { name: /Les commandes/ })).toBeNull();
  });
});

describe('the administration of the bots', () => {
  it('creates a bot, shows its token once, renews, disables and deletes it', async () => {
    const user = userEvent.setup();
    // From the help of the bot channel to the settings.
    const { router } = await renderApp(`/chat?c=${BOT_CHANNEL_ID}`);
    await user.click(await screen.findByRole('button', { name: 'Aide des commandes' }));
    await user.click(await screen.findByRole('button', { name: 'Gérer les bots' }));
    const dialog = await settingsPage('Bots');
    expect(router.state.location.pathname).toBe('/settings/admin/bots');
    await user.click(await within(dialog).findByRole('button', { name: 'Nouveau bot' }));
    const form = await screen.findByRole('dialog', { name: 'Nouveau bot' });
    await user.type(within(form).getByLabelText('Nom'), 'metro');
    const prefix = within(form).getByLabelText('Préfixe des commandes');
    await user.type(prefix, '!');
    // Taken by djsnake.
    await user.click(within(form).getByRole('button', { name: 'Créer le bot' }));
    expect((await within(form).findByRole('alert')).textContent).toContain('déjà pris');
    await user.clear(prefix);
    await user.type(prefix, '%');
    await user.click(within(form).getByRole('button', { name: 'Créer le bot' }));
    const secret = await within(dialog).findByLabelText('Jeton du bot');
    expect((secret as HTMLInputElement).value).toMatch(/^plb_/);
    expect(within(dialog).getByText(/ne sera plus jamais affiché/)).toBeTruthy();
    await user.click(await within(dialog).findByRole('button', { name: 'Copier' }));
    await user.click(within(dialog).getByRole('button', { name: 'J’ai copié le jeton' }));
    expect(within(dialog).queryByLabelText('Jeton du bot')).toBeNull();
    const row = within(dialog).getByText('metro').closest('li') as HTMLElement;
    const choose = async (name: string) => {
      await user.click(await within(row).findByRole('button', { name: 'Actions de metro' }));
      await user.click(await screen.findByRole('menuitem', { name }));
    };

    await choose('Renouveler le jeton');
    await user.click(await screen.findByRole('button', { name: 'Renouveler' }));
    expect(((await within(dialog).findByLabelText('Jeton du bot')) as HTMLInputElement).value).toMatch(
      /^plb_/,
    );
    await user.click(await within(dialog).findByRole('button', { name: 'J’ai copié le jeton' }));

    await choose('Désactiver');
    await user.click(
      await within(await screen.findByRole('alertdialog')).findByRole('button', { name: 'Désactiver' }),
    );
    expect(await within(row).findByText('Désactivé')).toBeTruthy();
    await choose('Activer');
    await waitFor(() => expect(within(row).queryByText('Désactivé')).toBeNull());

    await choose('Supprimer');
    await user.click(
      await within(await screen.findByRole('alertdialog')).findByRole('button', { name: 'Supprimer' }),
    );
    await waitFor(() => expect(within(dialog).queryByText('metro')).toBeNull());
  });

  it('is not offered to a member', async () => {
    setMyChatRole('member');
    await renderApp(`/chat?c=${SUPPORT}`);
    await screen.findByRole('navigation', { name: /Messagerie/ });
    await screen.findByRole('link', { name: /djsnake/ });
    expect(screen.queryByRole('button', { name: 'Gérer les bots' })).toBeNull();
  });

  it('shows no trace of bots on a server that has none', async () => {
    delete flag.__mockWithBots;
    resetChat();
    await renderApp(`/chat?c=${SUPPORT}`);
    await screen.findByRole('textbox', { name: /Écrire/ });
    expect(screen.queryByRole('link', { name: /bots|djsnake/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Gérer les bots' })).toBeNull();
  });
});

describe('a bot in a voice room', () => {
  it('has a tile with a badge, its status as an https link, no muted flag, and the manager removes it', async () => {
    const user = userEvent.setup();
    await renderApp(`/chat?room=${ATELIER}`);
    await user.click(await screen.findByRole('button', { name: 'Rejoindre' }));
    act(() =>
      mockBots.join('Atelier', { text: 'Daft Punk - Around the World', url: 'https://example.org/track' }),
    );
    const tiles = await screen.findByRole('list', { name: 'Participants' });
    const tile = (await within(tiles).findByText('djsnake')).closest('li') as HTMLElement;
    expect(within(tile).getByText('Bot')).toBeTruthy();
    const link = await within(tile).findByRole('link', { name: 'Daft Punk - Around the World' });
    expect(link.getAttribute('href')).toBe('https://example.org/track');
    expect(link.getAttribute('rel')).toContain('noopener');
    expect(within(tile).queryByRole('img', { name: 'Micro coupé' })).toBeNull();
    // The room's own roster flags it muted: the tile does not.
    act(() => mockRooms.patch(`bot:${DJ_ID}`, { muted: true }));
    await waitFor(() => expect(within(tile).queryByRole('img', { name: 'Micro coupé' })).toBeNull());
    // A status that is not https is text, never a link.
    act(() => mockBots.status({ text: 'x', url: 'http://example.org' }));
    await waitFor(() => expect(within(tile).queryByRole('link')).toBeNull());
    // Volume, and the way out for a manager (the caller made the room Détente? Atelier is Théo's: admin manages).
    await user.click(within(tile).getByRole('button', { name: /djsnake/ }));
    expect(await screen.findByLabelText(/Volume/)).toBeTruthy();
    expect(screen.queryByRole('menuitem', { name: /Couper son micro/ })).toBeNull();
    await user.click(screen.getByRole('menuitem', { name: 'Déconnecter du salon' }));
    await waitFor(() => expect(within(tiles).queryByText('djsnake')).toBeNull());
  });

  it('is in the left column without a muted flag and out of the count of a limited room', async () => {
    await renderApp('/chat');
    const list = await screen.findByRole('list', { name: 'Salons vocaux' });
    act(() => mockBots.join('Détente', { text: 'Lecture', url: null }));
    await waitFor(() => expect(within(list).getByText('djsnake')).toBeTruthy());
    expect(within(list).getByText('0 sur 4')).toBeTruthy();
    const mine = within(list).getByText('djsnake').closest('li') as HTMLElement;
    expect(within(mine).queryByRole('img', { name: 'Micro coupé' })).toBeNull();
  });
});
