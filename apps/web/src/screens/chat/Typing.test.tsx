// « … est en train d’écrire » (specs/api/chat.md#typing) on the screen, against the mock server (mocks/chat.ts).
import { act, cleanup, configure, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { liveTap } from '../../app/liveTap.ts';
import { resetChat } from '../../mocks/chat.ts';
import { mockBots } from '../../mocks/chatBots.ts';
import * as fx from '../../mocks/fixtures.ts';
import { renderApp } from '../../test/renderApp.tsx';

configure({ asyncUtilTimeout: 10_000 });

const GENERAL = fx.id(7102);
const flag = globalThis as { __mockWithBots?: boolean };
type Mock = {
  typing: (c: string, who?: string, parentId?: string | null) => void;
  incoming: (c: string, text: string, who?: string) => void;
};
const mock = () => (window as unknown as { __mockChat: Mock }).__mockChat;

beforeEach(() => {
  localStorage.clear();
  resetChat();
});
afterEach(() => {
  cleanup();
  delete flag.__mockWithBots;
  resetChat();
  mockBots.reset();
});

/** The line above the field, as it shows. */
const line = () => document.querySelector('[data-typing]')?.textContent ?? '';
/** What a screen reader was told last. */
const spoken = () => document.querySelector('[data-spoken]')?.textContent ?? '';

async function openGeneral() {
  const user = userEvent.setup();
  await renderApp(`/chat?c=${GENERAL}`);
  await screen.findByRole('heading', { level: 1, name: 'général' });
  const field = await screen.findByRole('textbox', { name: /Écrire/ });
  // What the page would put on its socket.
  const sent = vi.fn((_: object) => true);
  liveTap.send = sent;
  return { user, field, sent };
}

describe('who is typing', () => {
  it('is named above the field, up to two people, and announced once', async () => {
    await openGeneral();
    act(() => mock().typing(GENERAL, 'theo'));
    await waitFor(() => expect(line()).toBe('Théo Rossier est en train d’écrire'));
    expect(spoken()).toBe('Théo Rossier est en train d’écrire');
    act(() => mock().typing(GENERAL, 'claire'));
    await waitFor(() => expect(line()).toBe('Théo Rossier et Claire Dubois sont en train d’écrire'));
    act(() => mock().typing(GENERAL, 'julien'));
    await waitFor(() => expect(line()).toBe('Plusieurs personnes sont en train d’écrire'));
    // Théo's message: he is off the line, and nobody new is there to be announced.
    act(() => mock().incoming(GENERAL, 'Voilà', 'theo'));
    await waitFor(() => expect(line()).toBe('Claire Dubois et Julien Favre sont en train d’écrire'));
    expect(spoken()).toBe('Plusieurs personnes sont en train d’écrire');
  });

  it('is not announced again after a pause', async () => {
    await openGeneral();
    act(() => mock().typing(GENERAL, 'theo'));
    await waitFor(() => expect(spoken()).toContain('Théo'));
    act(() => mock().incoming(GENERAL, 'Voilà', 'theo'));
    await waitFor(() => expect(line()).toBe(''));
    act(() => mock().typing(GENERAL, 'theo'));
    await waitFor(() => expect(line()).toContain('Théo'));
    expect(spoken()).toBe('');
  });

  it('puts the dots next to the name of a direct conversation in the left column', async () => {
    await openGeneral();
    const people = await screen.findByRole('list', { name: 'Personnes' });
    const link = await within(people).findByRole('link', { name: /Claire Dubois/ });
    const name = link.textContent;
    const id = new URL(link.getAttribute('href') ?? '', 'http://x').searchParams.get('c') ?? '';
    const dots = () => link.querySelector('[class*="dots"]');
    expect(dots()).toBeNull();
    act(() => mock().typing(id, 'claire'));
    await waitFor(() => expect(dots()).toBeTruthy());
    expect(dots()?.getAttribute('aria-hidden')).toBe('true');
    expect(link.textContent).toBe(name);
    expect(line()).toBe('');
  });
});

describe('what the user types', () => {
  it('is said once for a burst, and not for an emptied field', async () => {
    const { user, field, sent } = await openGeneral();
    await user.type(field, '  ');
    expect(sent).not.toHaveBeenCalled();
    await user.type(field, 'Bonjour');
    expect(sent.mock.calls).toEqual([[{ type: 'typing', conversationId: GENERAL }]]);
    liveTap.onEvent?.(null);
    sent.mockClear();
    await user.clear(field);
    expect(sent).not.toHaveBeenCalled();
  });

  it('is not said for a command of a bot, being typed or complete', async () => {
    flag.__mockWithBots = true;
    mockBots.reset();
    const { user, field, sent } = await openGeneral();
    await screen.findByRole('link', { name: /djsnake/ });
    await user.type(field, '!play du jazz');
    expect(sent).not.toHaveBeenCalled();
    await user.clear(field);
    await user.type(field, 'Oui !');
    expect(sent).toHaveBeenCalledTimes(1);
  });

  it('in a posts channel, is said for a reply in its post, not for a new post nor an edited message', async () => {
    const post = async (path: string, body: object) =>
      (
        await fetch(path, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        })
      ).json();
    const user = userEvent.setup();
    const { team } = await post('/api/chat/teams', { name: 'annonces', memberIds: [fx.me.id], posts: true });
    const { message } = await post(`/api/chat/conversations/${team.id}/messages`, { title: 'Un', text: 'x' });
    await renderApp(`/chat?c=${team.id}`);
    const compose = await screen.findByRole('textbox', { name: /Écrire un post/ });
    const sent = vi.fn((_: object) => true);
    liveTap.send = sent;
    await user.type(compose, 'Nouveau');
    await user.clear(compose);
    await user.click(
      await within(await screen.findByRole('list', { name: 'Posts' })).findByRole('button', { name: /^Un/ }),
    );
    await user.click(await screen.findByRole('button', { name: 'Modifier le post' }));
    await user.type(await screen.findByRole('textbox', { name: 'Contenu' }), ' de plus');
    expect(sent).not.toHaveBeenCalled();
    await user.type(screen.getByRole('textbox', { name: 'Répondre' }), 'Oui');
    expect(sent.mock.calls).toEqual([[{ type: 'typing', conversationId: team.id, parentId: message.id }]]);
    // Someone replies to another post, then to this one.
    act(() => mock().typing(team.id, 'theo', fx.id(1)));
    act(() => mock().typing(team.id, 'claire', message.id));
    await waitFor(() => expect(line()).toBe('Claire Dubois est en train d’écrire'));
  });
});
