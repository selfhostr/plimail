import { route } from '@plimail/client';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetAiMock } from '../../mocks/aiFixtures.ts';
import { composeState, message, resetComposeMock } from '../../mocks/compose.ts';
import * as fx from '../../mocks/fixtures.ts';
import { server } from '../../mocks/server.ts';
import { renderApp } from '../../test/renderApp.tsx';
import { AUTOSAVE_MS } from './ComposePane.tsx';
import { useCompose } from './store.ts';

const selfhostr = fx.accounts[1];

type Sent = {
  accountId: string;
  to: string[];
  cc?: string[];
  subject: string;
  body: string;
  undoSeconds: number;
  attachments?: { filename: string; content: string }[];
  draft?: { uid: number; folder: string; accountId: string };
  inReplyTo?: string;
  references?: string;
  quotedBody?: string;
  forwardedAttachments?: unknown[];
};

// jsdom lays nothing out; ProseMirror asks for the caret's coordinates after each change.
beforeAll(() => {
  const empty = () => Object.assign([], { item: () => null }) as unknown as DOMRectList;
  const rect = () => new DOMRect(0, 0, 0, 0);
  Range.prototype.getClientRects = empty;
  Range.prototype.getBoundingClientRect = rect;
  document.elementFromPoint = () => null;
});

/** The mockup writes from selfhostr: the default sender of the preferences (Réglages › Comptes). */
function defaultSenderSelfhostr() {
  server.use(
    http.get(`*${route('auth.getPreferences').path}`, () =>
      HttpResponse.json({ ...fx.preferences, defaultSender: `account:${fx.accounts[1]?.id}` }),
    ),
  );
}

beforeEach(() => {
  defaultSenderSelfhostr();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 10, 30, 9, 0));
  resetComposeMock();
  localStorage.clear();
  useCompose.setState({ session: null, toast: null });
});
afterEach(() => {
  vi.useRealTimers();
  useCompose.setState({ session: null, toast: null });
});

async function openNew() {
  const view = await renderApp('/mail');
  await userEvent.click(screen.getByRole('button', { name: 'Écrire' }));
  const pane = await screen.findByRole('region', { name: 'Nouveau message' });
  await within(pane).findByRole('combobox', { name: 'De' });
  return { ...view, pane };
}

function bodyEditor() {
  return screen.getByRole('textbox', { name: 'Corps du message' });
}

async function addTo(text: string) {
  const to = screen.getByRole('combobox', { name: 'À' });
  await userEvent.type(to, `${text}{Enter}`);
}

/** A subject, so that sending asks nothing (an empty one is confirmed first, see ComposeComplete.test). */
async function addSubject(text = 'Point') {
  await userEvent.type(screen.getByRole('textbox', { name: 'Objet' }), text);
}

describe('compose', () => {
  it('opens in place of the reading pane, from the default sender, with the mockup fields', async () => {
    const { pane } = await openNew();
    const from = within(pane).getByRole('combobox', { name: 'De' }) as HTMLSelectElement;
    expect(from.value).toBe(`account:${selfhostr?.id}`);
    expect(from.selectedOptions[0]?.textContent).toBe('selfhostr · noe@selfhostr.test');
    expect(within(pane).getByRole('combobox', { name: 'À' })).toBe(document.activeElement);
    expect(within(pane).getByRole('textbox', { name: 'Objet' })).toBeTruthy();
    expect(within(pane).getByRole('toolbar', { name: 'Mise en forme' })).toBeTruthy();
    for (const name of ['Gras', 'Italique', 'Lien', 'Liste', 'Citation']) {
      expect(within(pane).getByRole('button', { name })).toBeTruthy();
    }
    expect(within(pane).queryByRole('combobox', { name: 'Cc' })).toBeNull();
    // The "own window" button is shown but inert; the assistant is live.
    expect(
      within(pane).getByRole('button', { name: "Rédiger avec l'IA" }).getAttribute('aria-disabled'),
    ).toBeNull();
    expect(
      within(pane).getByRole('button', { name: 'Ouvrir dans une fenêtre' }).getAttribute('aria-disabled'),
    ).toBe('true');
  });

  it('suggests contacts and turns typed addresses into chips', async () => {
    const { pane } = await openNew();
    const to = within(pane).getByRole('combobox', { name: 'À' });
    await userEvent.type(to, 'math');
    const option = await screen.findByRole('option', { name: /Mathieu/ });
    await userEvent.click(option);
    expect(within(pane).getByRole('button', { name: 'Retirer Mathieu' })).toBeTruthy();
    expect((to as HTMLInputElement).value).toBe('');

    await userEvent.type(to, 'Claire <claire@example.test>, bob@example.test{Enter}');
    expect(within(pane).getByRole('button', { name: 'Retirer Claire' })).toBeTruthy();
    expect(within(pane).getByRole('button', { name: 'Retirer bob@example.test' })).toBeTruthy();

    await userEvent.click(within(pane).getByRole('button', { name: 'Retirer Claire' }));
    expect(within(pane).queryByRole('button', { name: 'Retirer Claire' })).toBeNull();
    await userEvent.type(to, '{Backspace}');
    expect(within(pane).queryByRole('button', { name: 'Retirer bob@example.test' })).toBeNull();
  });

  it('shows Cc and Cci on demand', async () => {
    const { pane } = await openNew();
    await userEvent.click(within(pane).getByRole('button', { name: 'Cc Cci' }));
    expect(within(pane).getByRole('combobox', { name: 'Cc' })).toBeTruthy();
    expect(within(pane).getByRole('combobox', { name: 'Cci' })).toBeTruthy();
    expect(within(pane).queryByRole('button', { name: 'Cc Cci' })).toBeNull();
  });

  it('saves the draft when typing pauses, then replaces that copy', async () => {
    const { pane } = await openNew();
    await userEvent.type(within(pane).getByRole('textbox', { name: 'Objet' }), 'Shadow run');
    await waitFor(() => expect(composeState.drafts).toHaveLength(1), { timeout: AUTOSAVE_MS + 2000 });
    expect(composeState.drafts[0]).toMatchObject({ accountId: selfhostr?.id, subject: 'Shadow run' });
    expect(await within(pane).findByText('Brouillon enregistré à 09:00')).toBeTruthy();

    await userEvent.type(within(pane).getByRole('textbox', { name: 'Objet' }), ' G3');
    await waitFor(() => expect(composeState.drafts).toHaveLength(2), { timeout: AUTOSAVE_MS + 2000 });
    expect(composeState.drafts[1]).toMatchObject({
      subject: 'Shadow run G3',
      existingUid: 900,
      existingFolder: 'Drafts',
      existingAccountId: selfhostr?.id,
    });
  }, 15_000);

  it('closing keeps what was written as a draft', async () => {
    const { pane } = await openNew();
    await userEvent.type(within(pane).getByRole('textbox', { name: 'Objet' }), 'À garder');
    await userEvent.click(within(pane).getByRole('button', { name: 'Fermer, le brouillon est gardé' }));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Nouveau message' })).toBeNull());
    expect(composeState.drafts).toHaveLength(1);
    expect(composeState.drafts[0]).toMatchObject({ subject: 'À garder' });
  });

  it('the bin deletes the saved draft after confirmation', async () => {
    const { pane } = await openNew();
    await userEvent.type(within(pane).getByRole('textbox', { name: 'Objet' }), 'À jeter');
    await waitFor(() => expect(composeState.drafts).toHaveLength(1), { timeout: AUTOSAVE_MS + 2000 });
    await userEvent.click(within(pane).getByRole('button', { name: 'Supprimer le brouillon' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Supprimer ce brouillon ?' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Annuler' }));
    expect(composeState.deleted).toHaveLength(0);
    expect(screen.getByRole('region', { name: 'Nouveau message' })).toBeTruthy();

    await userEvent.click(within(pane).getByRole('button', { name: 'Supprimer le brouillon' }));
    await userEvent.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Supprimer' }),
    );
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Nouveau message' })).toBeNull());
    expect(composeState.deleted).toEqual([
      { uid: '900', query: `?accountId=${selfhostr?.id}&folder=Drafts` },
    ]);
  }, 15_000);

  it('attaches files as chips and removes them', async () => {
    const { pane } = await openNew();
    const input = pane.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File([new Uint8Array(96 * 1024)], 'checklist-G3.pdf', { type: 'application/pdf' });
    await userEvent.upload(input, file);
    const list = await within(pane).findByRole('list', { name: 'Pièces jointes' });
    expect(within(list).getByRole('listitem').textContent).toBe('PDFchecklist-G3.pdf96 Ko');
    await userEvent.click(within(list).getByRole('button', { name: 'Retirer checklist-G3.pdf' }));
    expect(within(pane).queryByRole('list', { name: 'Pièces jointes' })).toBeNull();
  });

  it('refuses to send without a recipient', async () => {
    const { pane } = await openNew();
    await userEvent.click(within(pane).getByRole('button', { name: /^Envoyer/ }));
    expect(within(pane).getByRole('alert').textContent).toBe('Ajoute au moins un destinataire.');
    expect(composeState.sends).toHaveLength(0);
  });

  it('sends with Ctrl+Enter, holds it for the undo delay, and Annuler brings it back', async () => {
    const { pane } = await openNew();
    await addTo('Mathieu <mathieu@selfhostr.test>');
    await userEvent.type(within(pane).getByRole('textbox', { name: 'Objet' }), 'Shadow run G3');
    const file = new File(['ok'], 'notes.txt', { type: 'text/plain' });
    await userEvent.upload(pane.querySelector('input[type="file"]') as HTMLInputElement, file);
    await within(pane).findByRole('list', { name: 'Pièces jointes' });

    await userEvent.type(within(pane).getByRole('textbox', { name: 'Objet' }), '{Control>}{Enter}{/Control}');
    await waitFor(() => expect(composeState.sends).toHaveLength(1));
    const sent = composeState.sends[0] as Sent;
    expect(sent).toMatchObject({
      accountId: selfhostr?.id,
      to: ['Mathieu <mathieu@selfhostr.test>'],
      subject: 'Shadow run G3',
      undoSeconds: 10,
      attachments: [
        { filename: 'notes.txt', content: 'b2s=', contentType: 'text/plain', encoding: 'base64' },
      ],
    });
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Nouveau message' })).toBeNull());
    const bar = screen.getByText('Envoyé').parentElement as HTMLElement;
    await userEvent.click(within(bar).getByRole('button', { name: 'Annuler' }));

    const back = await screen.findByRole('region', { name: 'Nouveau message' });
    expect(within(back).getByRole('button', { name: 'Retirer Mathieu' })).toBeTruthy();
    expect((within(back).getByRole('textbox', { name: 'Objet' }) as HTMLInputElement).value).toBe(
      'Shadow run G3',
    );
    expect(within(back).getByRole('list', { name: 'Pièces jointes' })).toBeTruthy();
    const [held] = composeState.held.values();
    expect(held?.status).toBe('cancelled');

    await userEvent.click(within(back).getByRole('button', { name: /^Envoyer/ }));
    await waitFor(() => expect(composeState.sends).toHaveLength(2));
    expect(composeState.sends[1]).toMatchObject({ subject: 'Shadow run G3', to: sent.to });
  });

  it('passes the draft it replaces to the send, so the server deletes it once sent', async () => {
    const { pane } = await openNew();
    await addTo('mathieu@selfhostr.test');
    await addSubject();
    await waitFor(() => expect(composeState.drafts).toHaveLength(1), { timeout: AUTOSAVE_MS + 2000 });
    await userEvent.click(within(pane).getByRole('button', { name: /^Envoyer/ }));
    await waitFor(() => expect(composeState.sends).toHaveLength(1));
    expect((composeState.sends[0] as Sent).draft).toEqual({
      uid: 900,
      folder: 'Drafts',
      accountId: selfhostr?.id,
    });
  }, 15_000);

  it('uses the undo delay of the settings', async () => {
    server.use(
      http.get(`*${route('auth.getPreferences').path}`, () =>
        HttpResponse.json({
          ...fx.preferences,
          defaultSender: `account:${fx.accounts[1]?.id}`,
          undoSendDelay: 0,
          undoSend: false,
        }),
      ),
    );
    const { pane } = await openNew();
    await addTo('mathieu@selfhostr.test');
    await addSubject();
    await userEvent.click(within(pane).getByRole('button', { name: /^Envoyer/ }));
    await waitFor(() => expect(composeState.sends).toHaveLength(1));
    expect((composeState.sends[0] as Sent).undoSeconds).toBe(0);
    expect(await screen.findByText('Envoyé')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Annuler' })).toBeNull();
  });

  it('Plus tard schedules the send', async () => {
    const { pane } = await openNew();
    await addTo('mathieu@selfhostr.test');
    await addSubject();
    await userEvent.click(within(pane).getByRole('button', { name: "Plus tard, programmer l'envoi" }));
    await userEvent.click(await screen.findByRole('button', { name: 'Demain, 08:00' }));
    await waitFor(() => expect(composeState.scheduled).toHaveLength(1));
    const body = composeState.scheduled[0] as { sendAt: string; clientKey: string; to: string[] };
    expect(new Date(body.sendAt).getTime()).toBe(new Date(2026, 11, 1, 8, 0).getTime());
    expect(body.to).toEqual(['mathieu@selfhostr.test']);
    expect(body.clientKey).toMatch(/^[0-9a-f-]{36}$/);
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Nouveau message' })).toBeNull());
    expect(screen.getByText(/^Envoi programmé/)).toBeTruthy();
  });

  it('opens with the c key, not while typing', async () => {
    await renderApp('/mail');
    fireEvent.keyDown(document.body, { key: 'c' });
    expect(await screen.findByRole('region', { name: 'Nouveau message' })).toBeTruthy();
    const subject = await screen.findByRole('textbox', { name: 'Objet' });
    await userEvent.type(subject, 'c');
    expect((subject as HTMLInputElement).value).toBe('c');
  });

  it('writes the body with the editor and sends its HTML', async () => {
    const { pane } = await openNew();
    await addTo('mathieu@selfhostr.test');
    await addSubject();
    const editor = bodyEditor();
    await userEvent.click(editor);
    await userEvent.keyboard('Salut Mathieu');
    await waitFor(() => expect(editor.textContent).toBe('Salut Mathieu'));
    await userEvent.click(within(pane).getByRole('button', { name: /^Envoyer/ }));
    await waitFor(() => expect(composeState.sends).toHaveLength(1));
    expect((composeState.sends[0] as Sent).body).toBe('<p>Salut Mathieu</p>');
  });
});

describe('the assistant in compose', () => {
  beforeEach(() => resetAiMock({}, 0));

  async function openAssistant(pane: HTMLElement) {
    await userEvent.click(within(pane).getByRole('button', { name: "Rédiger avec l'IA" }));
    return screen.findByRole('dialog', { name: 'Assistant IA' });
  }

  it('improves what is written, and replaces it only on Remplacer le texte', async () => {
    const { pane } = await openNew();
    await userEvent.click(bodyEditor());
    await userEvent.keyboard('ok pour ce soir');
    await waitFor(() => expect(bodyEditor().textContent).toBe('ok pour ce soir'));
    const dialog = await openAssistant(pane);
    await userEvent.click(within(dialog).getByRole('menuitem', { name: /Améliorer/ }));
    const panel = await screen.findByRole('region', { name: 'Texte amélioré' });
    await within(panel).findByText(/je lance le shadow run ce soir sur la VM de build/);
    expect(bodyEditor().textContent).toBe('ok pour ce soir');
    await userEvent.click(within(panel).getByRole('button', { name: 'Remplacer le texte' }));
    await waitFor(() => expect(bodyEditor().textContent).toMatch(/^Salut Mathieu,C'est validé de mon côté/));
    expect(screen.queryByRole('region', { name: 'Texte amélioré' })).toBeNull();
  });

  it('writes from a few words into an empty body', async () => {
    const { pane } = await openNew();
    const dialog = await openAssistant(pane);
    await userEvent.type(
      within(dialog).getByRole('textbox', { name: 'Rédiger à partir de quelques mots' }),
      'merci pour les photos{Enter}',
    );
    const panel = await screen.findByRole('region', { name: 'Brouillon' });
    await within(panel).findByText(/Merci pour les photos\./);
    await userEvent.click(within(panel).getByRole('button', { name: 'Insérer' }));
    await waitFor(() =>
      expect(bodyEditor().textContent).toBe('Bonjour,Merci pour les photos.Belle journée,Noé'),
    );
  });
});

describe('reply and forward', () => {
  async function openWith(mode: 'reply' | 'replyAll' | 'forward', title: string) {
    await renderApp('/mail');
    act(() => useCompose.getState().openCompose({ mode, messageId: message.id }));
    await screen.findByRole('combobox', { name: 'De' }, { timeout: 3000 });
    return screen.getByRole('region', { name: title });
  }

  it('Répondre answers the sender, quotes the original and threads the reply', async () => {
    const pane = await openWith('reply', 'Réponse');
    expect(within(pane).getByRole('button', { name: 'Retirer Mathieu' })).toBeTruthy();
    expect(within(pane).queryByRole('button', { name: 'Retirer Sophie Martin' })).toBeNull();
    expect((within(pane).getByRole('textbox', { name: 'Objet' }) as HTMLInputElement).value).toBe(
      'Re: shadow run G3',
    );
    // The original is folded under the text, and opens as text.
    await userEvent.click(within(pane).getByRole('button', { name: "Afficher le message d'origine" }));
    expect(within(pane).getByRole('region', { name: "Message d'origine" }).textContent).toContain(
      "> J'ai relu la PR du shadow run, deux remarques.",
    );
    await userEvent.click(within(pane).getByRole('button', { name: /^Envoyer/ }));
    await waitFor(() => expect(composeState.sends).toHaveLength(1));
    const sent = composeState.sends[0] as Sent;
    expect(sent.accountId).toBe(selfhostr?.id);
    expect(sent.to).toEqual(['Mathieu <mathieu@selfhostr.test>']);
    expect(sent.inReplyTo).toBe('<shadow-run-g3@selfhostr.test>');
    expect(sent.references).toBe('<g3-plan@selfhostr.test> <shadow-run-g3@selfhostr.test>');
    expect(sent.quotedBody).toContain("> J'ai relu la PR du shadow run, deux remarques.");
  });

  it('Répondre à tous adds the other recipients, never the user', async () => {
    const pane = await openWith('replyAll', 'Réponse');
    expect(within(pane).getByRole('button', { name: 'Retirer Mathieu' })).toBeTruthy();
    expect(within(pane).getByRole('button', { name: 'Retirer Sophie Martin' })).toBeTruthy();
    expect(within(pane).queryByRole('button', { name: 'Retirer Noé' })).toBeNull();
    const cc = within(pane).getByRole('combobox', { name: 'Cc' });
    expect(cc.parentElement?.textContent).toContain('Marc Dubois');
  });

  it('Transférer starts empty, with the original and its files attached', async () => {
    const pane = await openWith('forward', 'Transfert');
    expect(within(pane).queryByRole('button', { name: 'Retirer Mathieu' })).toBeNull();
    // The original's files are shown as chips, and go with the forward.
    const files = within(pane).getByRole('list', { name: 'Pièces jointes' });
    expect(within(files).getByRole('listitem').textContent).toContain('mesures.csv');
    expect((within(pane).getByRole('textbox', { name: 'Objet' }) as HTMLInputElement).value).toBe(
      'Fwd: shadow run G3',
    );
    await addTo('sophie.martin@perso.test');
    await userEvent.click(within(pane).getByRole('button', { name: /^Envoyer/ }));
    await waitFor(() => expect(composeState.sends).toHaveLength(1));
    const sent = composeState.sends[0] as Sent;
    expect(sent.forwardedAttachments).toEqual([{ messageId: message.id, part: '2' }]);
    expect(sent.quotedBody).toContain('---------- Message transféré ----------');
    expect(sent.inReplyTo).toBeUndefined();
  });
});
