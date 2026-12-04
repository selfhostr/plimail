import '../test/pgpRealm.ts';
import { route } from '@plimail/client';
import { configure, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { composeState, resetComposeMock } from '../mocks/compose.ts';
import * as fx from '../mocks/fixtures.ts';
import { server } from '../mocks/server.ts';
import { ACCOUNT_PASSWORD, pgpHandlers, resetPgpMocks } from '../mocks/settings/pgp.ts';
import { AUTOSAVE_MS } from '../screens/compose/ComposePane.tsx';
import { useCompose } from '../screens/compose/store.ts';
import { findFromPicker, pickFrom } from '../test/fromPicker.ts';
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
  await findFromPicker(pane);
  return { ...view, pane };
}

const fromGmail = async (_pane: HTMLElement) => pickFrom(`${gmail?.name} · ${gmail?.email_address}`);

async function write(pane: HTMLElement, to: string) {
  await userEvent.type(within(pane).getByRole('combobox', { name: 'À' }), `${to}{Enter}`);
  await userEvent.type(within(pane).getByRole('textbox', { name: 'Objet' }), 'Rendez-vous secret');
  await userEvent.type(screen.getByRole('textbox', { name: 'Corps du message' }), 'Le code est 1234');
}

const sendButton = (pane: HTMLElement) => within(pane).getByRole('button', { name: 'Envoyer' });
const more = (pane: HTMLElement) => within(pane).getByRole('button', { name: 'Autres façons d’envoyer' });

/** The chevron menu of Envoyer, opened; its « Envoyer chiffré » entry. */
async function encryptedItem(pane: HTMLElement) {
  await userEvent.click(more(pane));
  return screen.findByRole('menuitem', { name: /^Envoyer chiffré/ });
}

async function signOption(pane: HTMLElement) {
  await userEvent.click(within(pane).getByRole('button', { name: 'Options du message' }));
  await userEvent.click(await screen.findByRole('button', { name: 'Signer avec PGP' }));
  await userEvent.keyboard('{Escape}');
}

describe('Signer and Envoyer chiffré in Écrire', () => {
  it('has no sign or encrypt button in the bottom bar: Signer is an option, Envoyer chiffré a send action', async () => {
    const { pane } = await openNew();
    expect(within(pane).queryByRole('button', { name: /Chiffrer|Signer le message/ })).toBeNull();
    // no recipient yet: it says why
    const item = await encryptedItem(pane);
    expect(item.getAttribute('aria-disabled')).toBe('true');
    expect(item.textContent).toContain('Ajoutez d’abord un destinataire');
  });

  it('offers Envoyer chiffré only once every recipient has a known key', async () => {
    const { pane } = await openNew();
    await fromGmail(pane);
    await userEvent.type(within(pane).getByRole('combobox', { name: 'À' }), 'ann@example.org{Enter}');
    const item = await encryptedItem(pane);
    await waitFor(() => expect(item.getAttribute('aria-disabled')).toBeNull());
    await userEvent.keyboard('{Escape}');
    await userEvent.type(within(pane).getByRole('combobox', { name: 'À' }), 'sans.cle@example.net{Enter}');
    const again = await encryptedItem(pane);
    await waitFor(() => {
      expect(again.getAttribute('aria-disabled')).toBe('true');
      expect(again.textContent).toMatch(/Pas de clé publique pour sans.cle@example.net/);
    });
    expect(composeState.sends).toHaveLength(0);
  }, 40_000);

  it('sends the ciphertext and nothing of the text', async () => {
    const { pane } = await openNew();
    await fromGmail(pane);
    await userEvent.type(within(pane).getByRole('combobox', { name: 'À' }), 'ann@example.org{Enter}');
    await userEvent.type(within(pane).getByRole('textbox', { name: 'Objet' }), 'Objet chiffré');
    await userEvent.type(screen.getByRole('textbox', { name: 'Corps du message' }), 'Code 9876');
    const item = await encryptedItem(pane);
    await waitFor(() => expect(item.getAttribute('aria-disabled')).toBeNull());
    await userEvent.click(item);
    await waitFor(() => expect(composeState.sends).toHaveLength(1));
    const sent = composeState.sends[0] as Record<string, unknown>;
    expect(sent.pgp).toEqual({ encrypted: expect.stringContaining('BEGIN PGP MESSAGE') });
    expect(JSON.stringify(sent)).not.toMatch(/9876|Code/);
    expect(sent).toMatchObject({ to: ['ann@example.org'], subject: 'Objet chiffré', body: '' });
  }, 40_000);

  it('a copy saved in the clear goes with the send, which makes the server delete it', async () => {
    const { pane } = await openNew();
    await fromGmail(pane);
    await userEvent.type(within(pane).getByRole('combobox', { name: 'À' }), 'ann@example.org{Enter}');
    await userEvent.type(within(pane).getByRole('textbox', { name: 'Objet' }), 'Rendez-vous secret');
    await waitFor(() => expect(composeState.drafts).toHaveLength(1), { timeout: AUTOSAVE_MS + 5000 });
    const item = await encryptedItem(pane);
    await waitFor(() => expect(item.getAttribute('aria-disabled')).toBeNull());
    await userEvent.click(item);
    await waitFor(() => expect(composeState.sends).toHaveLength(1));
    expect((composeState.sends[0] as { draft?: unknown }).draft).toBeDefined();
  }, 40_000);

  it('asks for the key’s passphrase to sign, and sends a multipart/signed entity', async () => {
    const { pane } = await openNew();
    await fromGmail(pane);
    await write(pane, 'ann@example.org');
    await signOption(pane);
    await userEvent.click(sendButton(pane));
    const dialog = await screen.findByRole('dialog', { name: 'Déverrouiller la clé' });
    await userEvent.type(within(dialog).getByLabelText('Phrase de passe de la clé'), 'plimail-demo');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Déverrouiller' }));
    await waitFor(() => expect(composeState.sends).toHaveLength(1));
    const sent = composeState.sends[0] as { pgp: { signed: { content: string; signature: string } } };
    expect(sent.pgp.signed.signature).toContain('BEGIN PGP SIGNATURE');
    expect(atob(sent.pgp.signed.content)).toContain('Le code est 1234');
  }, 40_000);

  it('makes the key of an address that has none, with one prompt for the account password, then signs', async () => {
    const { pane } = await openNew(); // selfhostr: no key
    await write(pane, 'ann@example.org');
    await signOption(pane);
    await userEvent.click(sendButton(pane));
    const dialog = await screen.findByRole('dialog', { name: 'Créer votre clé de chiffrement' });
    await userEvent.type(within(dialog).getByLabelText('Mot de passe de votre compte'), 'faux');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Créer la clé et continuer' }));
    expect(await within(dialog).findByText('Mot de passe incorrect.')).toBeTruthy();
    expect(composeState.sends).toHaveLength(0);
    await userEvent.clear(within(dialog).getByLabelText('Mot de passe de votre compte'));
    await userEvent.type(within(dialog).getByLabelText('Mot de passe de votre compte'), ACCOUNT_PASSWORD);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Créer la clé et continuer' }));
    // the key is open for this tab: no second prompt
    await waitFor(() => expect(composeState.sends).toHaveLength(1), { timeout: 30_000 });
    const sent = composeState.sends[0] as { pgp: { signed: { signature: string } } };
    expect(sent.pgp.signed.signature).toContain('BEGIN PGP SIGNATURE');
    expect(screen.queryByRole('dialog', { name: 'Déverrouiller la clé' })).toBeNull();
  }, 60_000);

  it('does not send when the key prompt is closed', async () => {
    const { pane } = await openNew();
    await write(pane, 'ann@example.org');
    await signOption(pane);
    await userEvent.click(sendButton(pane));
    const dialog = await screen.findByRole('dialog', { name: 'Créer votre clé de chiffrement' });
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(dialog.isConnected).toBe(false));
    expect(await within(pane).findByText(/La clé n’a pas été créée/)).toBeTruthy();
    expect(composeState.sends).toHaveLength(0);
  }, 40_000);
});
