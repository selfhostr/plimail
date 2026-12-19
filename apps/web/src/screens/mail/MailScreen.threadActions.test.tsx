// Each opened mail of a conversation has its own Reply menu, acting on that mail; the conversation has one
// « Transférer la conversation », which carries every mail (mocks/conversationFixtures.ts, clientMails).
import { screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { accounts, id, preferences } from '../../mocks/fixtures.ts';
import { server } from '../../mocks/server.ts';
import { renderApp } from '../../test/renderApp.tsx';
import { useCompose } from '../compose/store.ts';

const selfhostr = accounts[1]?.id as string;
const [first, second, third] = [id(7981), id(7982), id(7983)] as const;

const clientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight');
beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 900 });
  Element.prototype.scrollTo ??= () => {};
});
afterAll(() => {
  if (clientHeight) Object.defineProperty(HTMLElement.prototype, 'clientHeight', clientHeight);
});
beforeEach(() => {
  server.use(
    http.get('*/api/auth/preferences', () => HttpResponse.json({ ...preferences, keepConversationsTogether: true })),
  );
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 10, 30, 12, 0));
  useCompose.setState({ sessions: [], toast: null });
});
afterEach(() => {
  vi.useRealTimers();
  useCompose.setState({ sessions: [], toast: null });
});

const reading = () => screen.getByRole('region', { name: 'Lecture' });
const sessions = () => useCompose.getState().sessions;

async function openConversation() {
  await renderApp(`/mail/${selfhostr}/Exemples?m=${third}`);
  await within(reading()).findByRole('region', { name: '2 mails plus anciens de la conversation' });
}

describe('a conversation of three mails', () => {
  it('a folded mail opens where it is, then has its own Reply menu, acting on it alone', async () => {
    await openConversation();
    const user = userEvent.setup();
    expect(document.getElementById(`mail-${second}`)?.tagName).toBe('BUTTON');
    await user.click(within(reading()).getByRole('button', { name: /J’ajoute une capture/ }));
    const card = await waitFor(() => {
      const el = document.getElementById(`mail-${second}`);
      expect(el?.tagName).toBe('DIV');
      return el as HTMLElement;
    });
    // The menu of the open mail, not the plain button of its foot.
    await user.click(within(card).getAllByRole('button', { name: 'Répondre' })[0] as HTMLElement);
    await user.click(await screen.findByRole('menuitem', { name: 'Transférer' }));
    expect(sessions().map((s) => [s.mode, s.messageId])).toEqual([['forward', second]]);

    await user.click(within(card).getAllByRole('button', { name: 'Répondre' })[0] as HTMLElement);
    await user.click(await screen.findByRole('menuitem', { name: 'Répondre à tous' }));
    expect(sessions().map((s) => [s.mode, s.messageId])).toEqual([
      ['forward', second],
      ['replyAll', second],
    ]);
  });

  it('the open mail keeps acting on itself', async () => {
    await openConversation();
    const user = userEvent.setup();
    const card = document.getElementById(`mail-${third}`) as HTMLElement;
    await user.click(within(card).getAllByRole('button', { name: 'Répondre' })[0] as HTMLElement);
    await user.click(await screen.findByRole('menuitem', { name: 'Transférer' }));
    expect(sessions().map((s) => [s.mode, s.messageId])).toEqual([['forward', third]]);
  });

  it('« Transférer les 3 mails » forwards every mail, oldest first', async () => {
    await openConversation();
    await userEvent
      .setup()
      .click(within(reading()).getByRole('button', { name: 'Transférer les 3 mails' }));
    expect(sessions().map((s) => [s.mode, s.messageId, s.thread])).toEqual([
      ['forwardThread', third, [first, second, third]],
    ]);
  });
});
