// What is being written is never lost: not when a query the window was loaded from fails or empties later
// (a reconnect refetches everything), not on a reload, and a draft the server refuses is said so.
import { route } from '@plimail/client';
import { act, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { composeState, message, resetComposeMock } from '../../mocks/compose.ts';
import * as fx from '../../mocks/fixtures.ts';
import { server } from '../../mocks/server.ts';
import { findFromPicker } from '../../test/fromPicker.ts';
import { renderApp } from '../../test/renderApp.tsx';
import { AUTOSAVE_MS, LOCAL_MS } from './ComposePane.tsx';
import { listLocal } from './localDraft.ts';
import { useCompose } from './store.ts';

beforeAll(() => {
  const empty = () => Object.assign([], { item: () => null }) as unknown as DOMRectList;
  const rect = () => new DOMRect(0, 0, 0, 0);
  Range.prototype.getClientRects = empty;
  Range.prototype.getBoundingClientRect = rect;
  document.elementFromPoint = () => null;
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 10, 30, 9, 0));
  resetComposeMock();
  localStorage.clear();
  useCompose.setState({ sessions: [], toast: null });
});
afterEach(() => {
  vi.useRealTimers();
  useCompose.setState({ sessions: [], toast: null });
});

const subjectOf = (pane: HTMLElement) =>
  (within(pane).getByRole('textbox', { name: 'Objet' }) as HTMLInputElement).value;

async function openNew() {
  const view = await renderApp('/mail');
  await userEvent.click(screen.getByRole('button', { name: 'Écrire' }));
  const pane = await screen.findByRole('region', { name: 'Nouveau message' });
  await findFromPicker(pane);
  return { ...view, pane };
}

const kept = () => listLocal(fx.me.id);

describe('a message being written', () => {
  it('stays when the accounts fail to load again behind it', async () => {
    const { pane, queryClient } = await openNew();
    await userEvent.type(within(pane).getByRole('textbox', { name: 'Objet' }), 'Pour Franzetti');
    server.use(http.get(`*${route('accounts.list').path}`, () => HttpResponse.json({}, { status: 502 })));
    await act(() => queryClient.invalidateQueries());
    await waitFor(() => expect(queryClient.getQueryState(['accounts.list'])?.status).toBe('error'));
    const still = screen.getByRole('region', { name: 'Nouveau message' });
    expect(subjectOf(still)).toBe('Pour Franzetti');
  });

  it('a reply stays when its original can no longer be read', async () => {
    const { queryClient } = await renderApp('/mail');
    act(() => useCompose.getState().openCompose({ mode: 'reply', messageId: message.id }));
    await findFromPicker(document.body, 3000);
    const pane = screen.getByRole('region', { name: 'Réponse' });
    await userEvent.type(await within(pane).findByRole('textbox', { name: 'Corps du message' }), 'Bonjour');
    server.use(http.get(`*${route('mail.getMessage').path}`, () => HttpResponse.json({}, { status: 404 })));
    await act(() => queryClient.invalidateQueries());
    const still = screen.getByRole('region', { name: 'Réponse' });
    expect(within(still).getByRole('textbox', { name: 'Corps du message' }).textContent).toContain('Bonjour');
    expect(within(still).queryByText('Impossible de charger le message.')).toBeNull();
  });

  it('comes back after a reload, from the copy kept in the browser', async () => {
    const first = await openNew();
    await userEvent.type(
      within(first.pane).getByRole('combobox', { name: 'À' }),
      'franzetti@example.test{Enter}',
    );
    await userEvent.type(within(first.pane).getByRole('textbox', { name: 'Objet' }), 'Devis');
    await waitFor(() => expect(kept()).toHaveLength(1), { timeout: LOCAL_MS + 1000 });
    first.unmount();
    // The save the closing page may have sent is done with before the count is taken.
    await new Promise((resolve) => setTimeout(resolve, 300));
    const before = composeState.drafts.length;
    useCompose.setState({ sessions: [], toast: null });

    await renderApp('/mail');
    await findFromPicker(document.body, 3000);
    const back = screen.getByRole('region', { name: 'Nouveau message' });
    expect(subjectOf(back)).toBe('Devis');
    expect(within(back).getByRole('button', { name: 'Retirer franzetti@example.test' })).toBeTruthy();
    expect(within(back).getByRole('alert').textContent).toContain('Brouillon restauré');
    // The server had no copy of it: it gets one without waiting for more typing.
    await waitFor(() => expect(composeState.drafts).toHaveLength(before + 1), {
      timeout: AUTOSAVE_MS + 2000,
    });
    expect(composeState.drafts.at(-1)).toMatchObject({ subject: 'Devis', to: ['franzetti@example.test'] });
  });

  it('leaves no copy once sent', async () => {
    const { pane } = await openNew();
    await userEvent.type(within(pane).getByRole('combobox', { name: 'À' }), 'franzetti@example.test{Enter}');
    await userEvent.type(within(pane).getByRole('textbox', { name: 'Objet' }), 'Devis');
    await waitFor(() => expect(kept()).toHaveLength(1), { timeout: LOCAL_MS + 1000 });
    await userEvent.click(within(pane).getByRole('button', { name: /^Envoyer/ }));
    await waitFor(() => expect(composeState.sends).toHaveLength(1));
    expect(kept()).toHaveLength(0);
  });

  it('says so when the server does not take the draft, and keeps it here', async () => {
    server.use(
      http.post(`*${route('mailSend.saveDraft').path}`, () => HttpResponse.json({}, { status: 500 })),
    );
    const { pane } = await openNew();
    await userEvent.type(within(pane).getByRole('textbox', { name: 'Objet' }), 'Devis');
    expect(
      await within(pane).findByText(
        'Non enregistré, nouvel essai…',
        undefined,
        { timeout: AUTOSAVE_MS + 2000 },
      ),
    ).toBeTruthy();
    expect(kept()[0]?.entry.draft.subject).toBe('Devis');
  });

  it('closes on the cross even when the server does not take the draft, and keeps it here', async () => {
    server.use(
      http.post(`*${route('mailSend.saveDraft').path}`, () => HttpResponse.json({}, { status: 500 })),
    );
    const { pane } = await openNew();
    await userEvent.type(within(pane).getByRole('textbox', { name: 'Objet' }), 'Devis');
    await userEvent.click(within(pane).getByRole('button', { name: 'Fermer, le brouillon est gardé' }));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Nouveau message' })).toBeNull());
    expect(kept()[0]?.entry.draft.subject).toBe('Devis');
  });
});
