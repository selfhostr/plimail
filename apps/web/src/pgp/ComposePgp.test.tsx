import '../test/pgpRealm.ts';
import { route } from '@plimail/client';
import { configure, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { composeState, resetComposeMock } from '../mocks/compose.ts';
import * as fx from '../mocks/fixtures.ts';
import { server } from '../mocks/server.ts';
import { pgpHandlers, resetPgpMocks } from '../mocks/settings/pgp.ts';
import { AUTOSAVE_MS } from '../screens/compose/ComposePane.tsx';
import { useCompose } from '../screens/compose/store.ts';
import { renderApp } from '../test/renderApp.tsx';
import { forgetUnlockedKeys } from './session.ts';

configure({ asyncUtilTimeout: 8000 });

const gmail = fx.accounts[2];

// jsdom lays nothing out; ProseMirror asks for the caret's coordinates after each change.
beforeAll(() => {
  const empty = () => Object.assign([], { item: () => null }) as unknown as DOMRectList;
  Range.prototype.getClientRects = empty;
  Range.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 0, 0);
  document.elementFromPoint = () => null;
});

beforeEach(() => {
  server.use(
    ...pgpHandlers,
    http.get(`*${route('auth.getPreferences').path}`, () =>
      HttpResponse.json({
        ...fx.preferences,
        defaultSender: `account:${fx.accounts[1]?.id}`,
        undoSendDelay: 0,
      }),
    ),
  );
  vi.useFakeTimers({ toFake: ['Date'] });
  // The fixtures are signed on 3 December: before that OpenPGP.js refuses a signature "from the future".
  vi.setSystemTime(new Date(2026, 11, 5, 9, 0));
  resetComposeMock();
  resetPgpMocks();
  forgetUnlockedKeys();
  localStorage.clear();
  useCompose.setState({ session: null, toast: null });
});
afterEach(() => {
  vi.useRealTimers();
  forgetUnlockedKeys();
  useCompose.setState({ session: null, toast: null });
});

async function openNew() {
  const view = await renderApp('/mail');
  await userEvent.click(screen.getByRole('button', { name: 'Écrire' }));
  const pane = await screen.findByRole('region', { name: 'Nouveau message' });
  await within(pane).findByRole('combobox', { name: 'De' });
  return { ...view, pane };
}

const fromGmail = async (pane: HTMLElement) =>
  userEvent.selectOptions(within(pane).getByRole('combobox', { name: 'De' }), `account:${gmail?.id}`);

async function write(pane: HTMLElement, to: string) {
  await userEvent.type(within(pane).getByRole('combobox', { name: 'À' }), `${to}{Enter}`);
  await userEvent.type(within(pane).getByRole('textbox', { name: 'Objet' }), 'Rendez-vous secret');
  await userEvent.type(screen.getByRole('textbox', { name: 'Corps du message' }), 'Le code est 1234');
}

const toggle = (pane: HTMLElement, name: string) => within(pane).getByRole('button', { name });
const sendButton = (pane: HTMLElement) => within(pane).getByRole('button', { name: /^Envoyer/ });

describe('Signer and Chiffrer in Écrire', () => {
  it('offers both in the bottom bar, off, and not without a key of one’s own for the address', async () => {
    const { pane } = await openNew();
    const sign = toggle(pane, 'Signer le message avec votre clé PGP');
    const encrypt = toggle(pane, 'Chiffrer le message avec OpenPGP');
    expect(sign.getAttribute('aria-pressed')).toBe('false');
    expect(encrypt.getAttribute('aria-pressed')).toBe('false');
    // selfhostr has no key
    expect(sign.hasAttribute('data-disabled')).toBe(true);
    expect(encrypt.hasAttribute('data-disabled')).toBe(true);
    await fromGmail(pane);
    await waitFor(() => expect(sign.hasAttribute('data-disabled')).toBe(false));
  });

  it('offers Chiffrer only once every recipient has a known key', async () => {
    const { pane } = await openNew();
    await fromGmail(pane);
    const encrypt = toggle(pane, 'Chiffrer le message avec OpenPGP');
    await userEvent.type(within(pane).getByRole('combobox', { name: 'À' }), 'ann@example.org{Enter}');
    await waitFor(() => expect(encrypt.hasAttribute('data-disabled')).toBe(false));
    await userEvent.type(within(pane).getByRole('combobox', { name: 'À' }), 'sans.cle@example.net{Enter}');
    await waitFor(() => expect(encrypt.hasAttribute('data-disabled')).toBe(true));
    await userEvent.click(within(pane).getByRole('button', { name: 'Plus d’informations' }));
    expect(await screen.findByText(/Pas de clé publique pour sans.cle@example.net/)).toBeTruthy();
  });

  it('sends the ciphertext and nothing of the text, and keeps no draft of it', async () => {
    const { pane } = await openNew();
    await fromGmail(pane);
    await userEvent.type(within(pane).getByRole('combobox', { name: 'À' }), 'ann@example.org{Enter}');
    const encrypt = toggle(pane, 'Chiffrer le message avec OpenPGP');
    await waitFor(() => expect(encrypt.hasAttribute('data-disabled')).toBe(false));
    await userEvent.click(encrypt);
    expect(encrypt.getAttribute('aria-pressed')).toBe('true');
    await userEvent.type(within(pane).getByRole('textbox', { name: 'Objet' }), 'Objet chiffré');
    await userEvent.type(screen.getByRole('textbox', { name: 'Corps du message' }), 'Code 9876');
    await userEvent.click(sendButton(pane));
    await waitFor(() => expect(composeState.sends).toHaveLength(1));
    const sent = composeState.sends[0] as Record<string, unknown>;
    expect(sent.pgp).toEqual({ encrypted: expect.stringContaining('BEGIN PGP MESSAGE') });
    expect(JSON.stringify(sent)).not.toMatch(/9876|Code/);
    expect(sent).toMatchObject({ to: ['ann@example.org'], subject: 'Objet chiffré', body: '' });
    // while the message is encrypted its text is never stored as a draft
    await new Promise((r) => setTimeout(r, AUTOSAVE_MS + 500));
    expect(JSON.stringify(composeState.drafts)).not.toMatch(/9876|Objet chiffr/);
  }, 40_000);

  it('takes a copy already saved in the clear off the server when Chiffrer is chosen', async () => {
    const { pane } = await openNew();
    await fromGmail(pane);
    await userEvent.type(within(pane).getByRole('combobox', { name: 'À' }), 'ann@example.org{Enter}');
    await userEvent.type(within(pane).getByRole('textbox', { name: 'Objet' }), 'Rendez-vous secret');
    await waitFor(() => expect(composeState.drafts).toHaveLength(1), { timeout: AUTOSAVE_MS + 5000 });
    const encrypt = toggle(pane, 'Chiffrer le message avec OpenPGP');
    await waitFor(() => expect(encrypt.hasAttribute('data-disabled')).toBe(false));
    await userEvent.click(encrypt);
    await waitFor(() => expect(composeState.deleted).toHaveLength(1));
    await userEvent.click(sendButton(pane));
    await waitFor(() => expect(composeState.sends).toHaveLength(1));
    // nothing left on the server for the send to replace
    expect((composeState.sends[0] as { draft?: unknown }).draft).toBeUndefined();
  }, 40_000);

  it('asks for the key’s passphrase to sign, and sends a multipart/signed entity', async () => {
    const { pane } = await openNew();
    await fromGmail(pane);
    await write(pane, 'ann@example.org');
    await userEvent.click(toggle(pane, 'Signer le message avec votre clé PGP'));
    await userEvent.click(sendButton(pane));
    const dialog = await screen.findByRole('dialog', { name: 'Déverrouiller la clé' });
    await userEvent.type(within(dialog).getByLabelText('Phrase de passe de la clé'), 'plimail-demo');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Déverrouiller' }));
    await waitFor(() => expect(composeState.sends).toHaveLength(1));
    const sent = composeState.sends[0] as { pgp: { signed: { content: string; signature: string } } };
    expect(sent.pgp.signed.signature).toContain('BEGIN PGP SIGNATURE');
    expect(atob(sent.pgp.signed.content)).toContain('Le code est 1234');
  }, 40_000);

  it('stops a send whose recipients lost their keys rather than send it in the clear', async () => {
    const { pane } = await openNew();
    await fromGmail(pane);
    await write(pane, 'ann@example.org');
    const encrypt = toggle(pane, 'Chiffrer le message avec OpenPGP');
    await waitFor(() => expect(encrypt.hasAttribute('data-disabled')).toBe(false));
    await userEvent.click(encrypt);
    await userEvent.type(within(pane).getByRole('combobox', { name: 'À' }), 'sans.cle@example.net{Enter}');
    await userEvent.click(sendButton(pane));
    expect(await within(pane).findByText(/Pas de clé publique pour sans.cle@example.net/)).toBeTruthy();
    expect(composeState.sends).toHaveLength(0);
  });
});
