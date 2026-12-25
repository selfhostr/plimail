import '../test/pgpRealm.ts';
import { route } from '@plimail/client';
import { act, configure, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { composeState, message, messageBody, resetComposeMock } from '../mocks/compose.ts';
import * as fx from '../mocks/fixtures.ts';
import { server } from '../mocks/server.ts';
import { ACCOUNT_PASSWORD, pgpHandlers, resetPgpMocks } from '../mocks/settings/pgp.ts';
import { AUTOSAVE_MS } from '../screens/compose/ComposePane.tsx';
import { undoHeldSend } from '../screens/compose/held.ts';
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
  useCompose.setState({ sessions: [], toast: null });
});
afterEach(() => {
  vi.useRealTimers();
  forgetUnlockedKeys();
  useCompose.setState({ sessions: [], toast: null });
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

/** « Chiffrer avec PGP », in « … » of the foot once it is open. */
const lock = () => screen.getByRole('button', { name: 'Chiffrer avec PGP' });

/** Opens « … » of the foot, runs `fn` in it, and closes it (it covers the rest of the window while open). */
async function inOptions(pane: HTMLElement, fn: () => Promise<void> | void) {
  await userEvent.click(within(pane).getByRole('button', { name: 'Options du message' }));
  const dialog = await screen.findByRole('dialog', { name: 'Options du message' });
  await fn();
  await userEvent.keyboard('{Escape}');
  await waitFor(() => expect(dialog.isConnected).toBe(false));
}

/** What the lock says about itself beyond its name: why it cannot be turned on. */
function lockReason(button: HTMLElement): string {
  const id = button.getAttribute('aria-describedby');
  return id ? (document.getElementById(id)?.textContent ?? '') : '';
}

/** Turns encryption on once every recipient has a key; the foot then says so. */
async function encryptOn(pane: HTMLElement) {
  await inOptions(pane, async () => {
    await waitFor(() => expect(lock().getAttribute('aria-disabled')).toBeNull(), { timeout: 15_000 });
    await userEvent.click(lock());
    expect(lock().getAttribute('aria-pressed')).toBe('true');
  });
  expect(within(pane.querySelector('footer') as HTMLElement).getByText('Chiffré')).toBeTruthy();
}

async function signOption(pane: HTMLElement) {
  await userEvent.click(within(pane).getByRole('button', { name: 'Options du message' }));
  await userEvent.click(await screen.findByRole('button', { name: 'Signer avec PGP' }));
  await userEvent.keyboard('{Escape}');
}

/** No key of the user's own: a message to be encrypted is then kept nowhere. */
async function withoutKeys() {
  const { keys } = (await (await fetch('/api/pgp/keys')).json()) as { keys: { id: string }[] };
  for (const k of keys) await fetch(`/api/pgp/keys/${k.id}`, { method: 'DELETE' });
}

describe('Signer and the encryption lock in Écrire', () => {
  it('encrypts from « … » of the foot, between the bin and Envoyer, not from the menu of Envoyer', async () => {
    const { pane } = await openNew();
    const dots = within(pane).getByRole('button', { name: 'Options du message' });
    const bin = within(pane).getByRole('button', { name: 'Supprimer le brouillon' });
    expect(bin.compareDocumentPosition(dots) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(dots.compareDocumentPosition(sendButton(pane)) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await inOptions(pane, async () => {
      const button = lock();
      expect(button.getAttribute('aria-pressed')).toBe('false');
      // no recipient yet: it cannot be turned on, and says why, in words on screen
      expect(button.getAttribute('aria-disabled')).toBe('true');
      expect(lockReason(button)).toContain('Ajoutez d’abord un destinataire');
      expect(screen.getByText(/Ajoutez d’abord un destinataire/).hidden).toBe(false);
      await userEvent.click(button);
      expect(button.getAttribute('aria-pressed')).toBe('false');
    });
    expect(within(pane).queryByText('Chiffré')).toBeNull();
    await userEvent.click(more(pane));
    expect(await screen.findByRole('menuitem', { name: 'Envoyer plus tard' })).toBeTruthy();
    expect(screen.queryByRole('menuitem', { name: /chiffré/i })).toBeNull();
    // « Signer » is still an option of the message.
    expect(within(pane).queryByRole('button', { name: /Signer le message/ })).toBeNull();
  });

  it('can be turned on only once every recipient has a known key', async () => {
    const { pane } = await openNew();
    await fromGmail(pane);
    await userEvent.type(within(pane).getByRole('combobox', { name: 'À' }), 'ann@example.org{Enter}');
    await encryptOn(pane);
    await inOptions(pane, async () => {
      await userEvent.click(lock());
      expect(lock().getAttribute('aria-pressed')).toBe('false');
    });
    expect(within(pane).queryByText('Chiffré')).toBeNull();
    await userEvent.type(within(pane).getByRole('combobox', { name: 'À' }), 'sans.cle@example.net{Enter}');
    await inOptions(pane, () =>
      waitFor(() => {
        expect(lock().getAttribute('aria-disabled')).toBe('true');
        expect(lockReason(lock())).toMatch(/Pas de clé publique pour sans.cle@example.net/);
      }),
    );
    expect(composeState.sends).toHaveLength(0);
  }, 40_000);

  it('on, it never lets the message go in the clear when a recipient without a key is added', async () => {
    const { pane } = await openNew();
    await fromGmail(pane);
    await write(pane, 'ann@example.org');
    await encryptOn(pane);
    await userEvent.type(within(pane).getByRole('combobox', { name: 'À' }), 'sans.cle@example.net{Enter}');
    await inOptions(pane, async () => {
      await waitFor(() => expect(lockReason(lock())).toMatch(/sans.cle@example.net/));
      expect(lock().getAttribute('aria-pressed')).toBe('true');
    });
    // still said in the foot: nothing leaves in the clear
    expect(within(pane.querySelector('footer') as HTMLElement).getByText('Chiffré')).toBeTruthy();
    await userEvent.click(sendButton(pane));
    expect((await within(pane).findByRole('alert')).textContent).toMatch(
      /Pas de clé publique pour sans.cle@example.net/,
    );
    expect(composeState.sends).toHaveLength(0);
    // nor later
    await userEvent.click(more(pane));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Envoyer plus tard' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Dans 1 heure' }));
    expect(composeState.scheduled).toHaveLength(0);
  }, 40_000);

  it('sends the ciphertext and nothing of the text', async () => {
    const { pane } = await openNew();
    await fromGmail(pane);
    await userEvent.type(within(pane).getByRole('combobox', { name: 'À' }), 'ann@example.org{Enter}');
    await userEvent.type(within(pane).getByRole('textbox', { name: 'Objet' }), 'Objet chiffré');
    await userEvent.type(screen.getByRole('textbox', { name: 'Corps du message' }), 'Code 9876');
    await encryptOn(pane);
    await userEvent.click(sendButton(pane));
    await waitFor(() => expect(composeState.sends).toHaveLength(1));
    const sent = composeState.sends[0] as Record<string, unknown>;
    expect(sent.pgp).toEqual({ encrypted: expect.stringContaining('BEGIN PGP MESSAGE') });
    expect(JSON.stringify(sent)).not.toMatch(/9876|Code/);
    expect(sent).toMatchObject({ to: ['ann@example.org'], subject: 'Objet chiffré', body: '' });
  }, 40_000);

  it('keeps its draft encrypted to the user’s own key, and opens it again with that key', async () => {
    const { pane } = await openNew();
    await fromGmail(pane);
    await write(pane, 'ann@example.org');
    await encryptOn(pane);
    type Saved = Record<string, unknown> & { pgp?: { encrypted: string } };
    const last = () => composeState.drafts.at(-1) as Saved | undefined;
    await waitFor(() => expect(last()?.pgp?.encrypted).toContain('BEGIN PGP MESSAGE'), {
      timeout: AUTOSAVE_MS + 8000,
    });
    // The recipients and the subject are what a sent message shows too; the text is not there.
    expect(last()).toMatchObject({ to: ['ann@example.org'], subject: 'Rendez-vous secret' });
    expect(JSON.stringify(last())).not.toMatch(/1234|"body"/);
    expect(JSON.stringify({ ...localStorage })).not.toMatch(/1234|secret/);
    await waitFor(() => expect(within(pane).getByText(/^Brouillon enregistré à/)).toBeTruthy());
    expect(within(pane).queryByText(/n’est pas enregistré/)).toBeNull();
    expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(true);
    await userEvent.click(within(pane).getByRole('button', { name: /^Fermer/ }));
    await waitFor(() => expect(useCompose.getState().sessions).toHaveLength(0));

    const boundary = 'b';
    const raw = `From: noe@gmail.test\r\nContent-Type: multipart/encrypted; protocol="application/pgp-encrypted"; boundary="${boundary}"\r\n\r\n--b\r\nContent-Type: application/pgp-encrypted\r\n\r\nVersion: 1\r\n\r\n--b\r\nContent-Type: application/octet-stream\r\n\r\n${last()?.pgp?.encrypted}\r\n--b--\r\n`;
    server.use(
      http.get(`*${route('mail.getMessage').path}`, () =>
        HttpResponse.json({ ...message, uid: '901', folder: 'Drafts', account_id: gmail?.id }),
      ),
      http.get(`*${route('mail.getBody').path}`, () =>
        HttpResponse.json({ ...messageBody, html: null, text: null, attachments: [], pgp: 'encrypted' }),
      ),
      http.get(`*${route('mail.getRawMessage').path}`, () => new HttpResponse(raw)),
    );
    act(() => useCompose.getState().openCompose({ mode: 'draft', messageId: message.id }));
    await userEvent.click(await screen.findByRole('button', { name: 'Déverrouiller et lire' }));
    const dialog = await screen.findByRole('dialog', { name: 'Déverrouiller la clé' });
    await userEvent.type(within(dialog).getByLabelText('Phrase de passe de la clé'), 'plimail-demo');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Déverrouiller' }));
    const text = await screen.findByRole('textbox', { name: 'Corps du message' });
    expect(text.textContent).toContain('Le code est 1234');
    const back = await screen.findByRole('region', { name: 'Nouveau message' });
    expect(within(back.querySelector('footer') as HTMLElement).getByText('Chiffré')).toBeTruthy();
    const before = composeState.drafts.length;
    await userEvent.type(within(back).getByRole('textbox', { name: 'Objet' }), ' !');
    await waitFor(() => expect(composeState.drafts.length).toBeGreaterThan(before), {
      timeout: AUTOSAVE_MS + 8000,
    });
    expect(last()).toMatchObject({ existingUid: 901, existingEncrypted: true });
    expect(last()?.pgp?.encrypted).toContain('BEGIN PGP MESSAGE');
  }, 90_000);

  it('deletes the copy saved in the clear when it is turned on, and saves no other', async () => {
    await withoutKeys();
    const { pane } = await openNew();
    await fromGmail(pane);
    await userEvent.type(within(pane).getByRole('combobox', { name: 'À' }), 'ann@example.org{Enter}');
    await userEvent.type(within(pane).getByRole('textbox', { name: 'Objet' }), 'Rendez-vous secret');
    await waitFor(() => expect(composeState.drafts).toHaveLength(1), { timeout: AUTOSAVE_MS + 5000 });
    await encryptOn(pane);
    await waitFor(() => expect(composeState.deleted).toHaveLength(1));
    await userEvent.type(screen.getByRole('textbox', { name: 'Corps du message' }), 'Le code est 1234');
    await new Promise((done) => setTimeout(done, AUTOSAVE_MS + 1000));
    expect(composeState.drafts).toHaveLength(1);
    expect(JSON.stringify({ ...localStorage })).not.toMatch(/1234|secret/);
    expect(
      within(pane).getByText(
        'Ce brouillon n’est pas enregistré. Ce qui avait été enregistré en clair a été supprimé.',
      ),
    ).toBeTruthy();
    // Leaving the page asks first: nothing else has the text.
    expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(false);
  }, 60_000);

  it('deletes the files uploaded for the saves in the clear, and uploads none once it is to be encrypted', async () => {
    const { pane } = await openNew();
    await fromGmail(pane);
    await userEvent.type(within(pane).getByRole('combobox', { name: 'À' }), 'ann@example.org{Enter}');
    const attach = (name: string) =>
      userEvent.upload(
        pane.querySelector('input[type="file"]') as HTMLInputElement,
        new File([new Uint8Array(300 * 1024)], name, { type: 'application/pdf' }),
      );
    await userEvent.type(within(pane).getByRole('textbox', { name: 'Objet' }), 'Rendez-vous');
    await userEvent.type(screen.getByRole('textbox', { name: 'Corps du message' }), 'Le code');
    await attach('secret.pdf');
    await waitFor(() => expect(composeState.drafts).toHaveLength(1), { timeout: AUTOSAVE_MS + 5000 });
    expect(composeState.uploads).toHaveLength(1);
    await encryptOn(pane);
    await waitFor(() => expect(composeState.uploads).toHaveLength(0));
    await attach('autre.pdf');
    await waitFor(() => expect(composeState.drafts.length).toBeGreaterThan(1), {
      timeout: AUTOSAVE_MS + 5000,
    });
    expect(composeState.uploads).toHaveLength(0);
    await userEvent.click(sendButton(pane));
    await waitFor(() => expect(composeState.sends).toHaveLength(1), { timeout: 15_000 });
    expect(Object.keys(composeState.sends[0] as object)).not.toContain('uploadedAttachments');
  }, 60_000);

  it('saves nothing in the clear and leaves no file there when it is turned on during an upload', async () => {
    let go = () => {};
    const asked = vi.fn();
    server.use(
      http.post(`*${route('mailSend.uploadAttachment').path}`, async () => {
        asked();
        await new Promise<void>((resolve) => {
          go = resolve;
        });
        return undefined;
      }),
    );
    const { pane } = await openNew();
    await fromGmail(pane);
    await userEvent.type(within(pane).getByRole('combobox', { name: 'À' }), 'ann@example.org{Enter}');
    await inOptions(pane, () =>
      waitFor(() => expect(lock().getAttribute('aria-disabled')).toBeNull(), { timeout: 15_000 }),
    );
    // Whatever was saved before the file came.
    const before = composeState.drafts.length;
    await userEvent.upload(
      pane.querySelector('input[type="file"]') as HTMLInputElement,
      new File([new Uint8Array(300 * 1024)], 'secret.pdf', { type: 'application/pdf' }),
    );
    await waitFor(() => expect(asked).toHaveBeenCalled(), { timeout: AUTOSAVE_MS + 5000 });
    await encryptOn(pane);
    go();
    await waitFor(() => expect(composeState.drafts.length).toBeGreaterThan(before), {
      timeout: AUTOSAVE_MS + 10_000,
    });
    for (const d of composeState.drafts.slice(before)) expect(d).toHaveProperty('pgp.encrypted');
    await waitFor(() => expect(composeState.uploads).toHaveLength(0));
  }, 60_000);

  it('says when a copy in the clear cannot be found to be deleted', async () => {
    server.use(
      http.post(`*${route('mailSend.saveDraft').path}`, async ({ request }) => {
        composeState.drafts.push(await request.json());
        return HttpResponse.json({ uid: null, folder: 'Drafts' });
      }),
    );
    await withoutKeys();
    const { pane } = await openNew();
    await fromGmail(pane);
    await userEvent.type(within(pane).getByRole('combobox', { name: 'À' }), 'ann@example.org{Enter}');
    await waitFor(() => expect(composeState.drafts).toHaveLength(1), { timeout: AUTOSAVE_MS + 5000 });
    await encryptOn(pane);
    expect((await within(pane).findByRole('alert')).textContent).toMatch(/supprimez-la vous-même/);
    expect(within(pane).getByText('Ce brouillon n’est pas enregistré.')).toBeTruthy();
  }, 40_000);

  it('asks before closing a message it does not keep', async () => {
    await withoutKeys();
    const { pane } = await openNew();
    await fromGmail(pane);
    await write(pane, 'ann@example.org');
    await encryptOn(pane);
    await userEvent.click(within(pane).getByRole('button', { name: 'Fermer' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog.textContent).toMatch(/n’est enregistré nulle part/);
    expect(useCompose.getState().sessions).toHaveLength(1);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Annuler' }));
    expect(useCompose.getState().sessions).toHaveLength(1);
  }, 40_000);

  it('brought back by Annuler, a message is still to be encrypted', async () => {
    server.use(
      http.get(`*${route('auth.getPreferences').path}`, () =>
        HttpResponse.json({ ...fx.preferences, undoSendDelay: 10 }),
      ),
    );
    const { pane } = await openNew();
    await fromGmail(pane);
    await write(pane, 'ann@example.org');
    await encryptOn(pane);
    await userEvent.click(sendButton(pane));
    await waitFor(() => expect(composeState.sends).toHaveLength(1));
    await waitFor(() => expect(useCompose.getState().toast?.undo).toBeDefined());
    // What Annuler, a send that fails later (held.ts) and a window of its own (popout.ts) all give back.
    const undo = useCompose.getState().toast?.undo;
    if (undo) await undoHeldSend(undo.pendingId, undo.draft);
    const back = await screen.findByRole('region', { name: 'Nouveau message' });
    expect(within(back.querySelector('footer') as HTMLElement).getByText('Chiffré')).toBeTruthy();
    // The keys of the recipients are looked up again before it may go.
    await waitFor(async () => {
      if (composeState.sends.length < 2 && back.isConnected) await userEvent.click(sendButton(back));
      expect(composeState.sends).toHaveLength(2);
    });
    const sent = composeState.sends[1] as Record<string, unknown>;
    expect(sent.pgp).toEqual({ encrypted: expect.stringContaining('BEGIN PGP MESSAGE') });
    expect(JSON.stringify(sent)).not.toContain('1234');
  }, 60_000);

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
