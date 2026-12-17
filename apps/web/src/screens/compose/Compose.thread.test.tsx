// Forwarding from a conversation: one mail carries its own files, and the conversation carries every mail, quoted
// from the oldest to the newest with its header, and the files of each (mocks/conversationFixtures.ts, clientMails).
import { route } from '@plimail/client';
import { act, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { composeState, resetComposeMock } from '../../mocks/compose.ts';
import * as fx from '../../mocks/fixtures.ts';
import { server } from '../../mocks/server.ts';
import { findFromPicker } from '../../test/fromPicker.ts';
import { renderApp } from '../../test/renderApp.tsx';
import { useCompose } from './store.ts';

type Sent = {
  forwardedAttachments?: { messageId: string; part: string }[];
  quotedBody?: string;
  subject: string;
};

const first = fx.id(7981);
const second = fx.id(7982);
const third = fx.id(7983);

beforeAll(() => {
  const empty = () => Object.assign([], { item: () => null }) as unknown as DOMRectList;
  Range.prototype.getClientRects = empty;
  Range.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 0, 0);
  document.elementFromPoint = () => null;
});

beforeEach(() => {
  server.use(
    http.get(`*${route('auth.getPreferences').path}`, () =>
      HttpResponse.json({ ...fx.preferences, defaultSender: `account:${fx.accounts[1]?.id}` }),
    ),
  );
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 10, 30, 12, 0));
  resetComposeMock();
  localStorage.clear();
  useCompose.setState({ sessions: [], toast: null });
});
afterEach(() => {
  vi.useRealTimers();
  useCompose.setState({ sessions: [], toast: null });
});

async function open(request: Parameters<ReturnType<typeof useCompose.getState>['openCompose']>[0]) {
  await renderApp('/mail');
  act(() => useCompose.getState().openCompose(request));
  await findFromPicker(document.body, 3000);
  return screen.getByRole('region', { name: 'Transfert' });
}

async function send(pane: HTMLElement) {
  await userEvent.type(within(pane).getByRole('combobox', { name: 'À' }), 'colleague@x.test{Enter}');
  await userEvent.click(within(pane).getByRole('button', { name: /^Envoyer/ }));
  await waitFor(() => expect(composeState.sends).toHaveLength(1));
  return composeState.sends[0] as Sent;
}

const names = (pane: HTMLElement) =>
  within(within(pane).getByRole('list', { name: 'Pièces jointes' }))
    .getAllByRole('listitem')
    .map((li) => li.textContent ?? '');

describe('forwarding one mail of a conversation', () => {
  it('attaches the files of that mail alone, under its own header', async () => {
    const pane = await open({ mode: 'forward', messageId: second });
    expect(names(pane)).toHaveLength(2);
    expect(names(pane)[0]).toContain('accueil-remarques.png');
    expect(names(pane)[1]).toContain('logo-agrandi.svg');
    const sent = await send(pane);
    expect(sent.forwardedAttachments).toEqual([
      { messageId: second, part: '2' },
      { messageId: second, part: '3' },
    ]);
    expect(sent.quotedBody).toContain('De : Sophie Martin <sophie.martin@atelier-lumen.test>');
    expect(sent.quotedBody).toContain('Objet : Re: Retours sur la maquette du site');
    expect(sent.quotedBody).toContain('J’ajoute une capture');
    expect(sent.quotedBody).not.toContain('Dernier point');
  });
});

describe('forwarding the whole conversation', () => {
  const thread = [first, second, third];

  it('quotes every mail oldest first, each with its header, and attaches the files of each', async () => {
    const pane = await open({ mode: 'forwardThread', messageId: third, thread });
    expect(names(pane).map((n) => n.replace(/\d+ Ko.*/, '').trim())).toEqual([
      expect.stringContaining('retours-maquette-v1.pdf'),
      expect.stringContaining('accueil-remarques.png'),
      expect.stringContaining('logo-agrandi.svg'),
    ]);
    const sent = await send(pane);
    expect(sent.subject).toBe('Fwd: Re: Retours sur la maquette du site');
    // Part "2" is in two mails: each file stays tied to its mail.
    expect(sent.forwardedAttachments).toEqual([
      { messageId: first, part: '2' },
      { messageId: second, part: '2' },
      { messageId: second, part: '3' },
    ]);
    const quoted = sent.quotedBody ?? '';
    expect(quoted.match(/---------- Message transféré ----------/g)).toHaveLength(3);
    expect(quoted.match(/De : Sophie Martin <sophie\.martin@atelier-lumen\.test>/g)).toHaveLength(3);
    expect(quoted.match(/À : /g)).toHaveLength(3);
    expect(quoted.match(/Date : /g)).toHaveLength(3);
    const at = (s: string) => quoted.indexOf(s);
    expect(at('Voici nos retours')).toBeGreaterThan(-1);
    expect(at('Voici nos retours')).toBeLessThan(at('J’ajoute une capture'));
    expect(at('J’ajoute une capture')).toBeLessThan(at('Dernier point'));
  });

  it('removing a file takes off that file of that mail, not the same part of another', async () => {
    const pane = await open({ mode: 'forwardThread', messageId: third, thread });
    await userEvent.click(within(pane).getByRole('button', { name: 'Retirer accueil-remarques.png' }));
    const sent = await send(pane);
    expect(sent.forwardedAttachments).toEqual([
      { messageId: first, part: '2' },
      { messageId: second, part: '3' },
    ]);
  });
});
