import { route } from '@plimail/client';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { chatRequests, setChatPace } from '../../mocks/aiChat.ts';
import { resetAiMock } from '../../mocks/aiFixtures.ts';
import { composeState, message, messageBody, resetComposeMock } from '../../mocks/compose.ts';
import * as fx from '../../mocks/fixtures.ts';
import { server } from '../../mocks/server.ts';
import { currentFrom, findFromPicker, pickFrom, sendLater } from '../../test/fromPicker.ts';
import { renderApp } from '../../test/renderApp.tsx';
import { resetDock } from '../ai/conversation.ts';
import { AUTOSAVE_MS } from './ComposePane.tsx';
import { currentSession, useCompose } from './store.ts';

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
  quotedBodyHtml?: string;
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
  useCompose.setState({ sessions: [], toast: null });
});
afterEach(() => {
  vi.useRealTimers();
  useCompose.setState({ sessions: [], toast: null });
});

async function openNew() {
  const view = await renderApp('/mail');
  await userEvent.click(screen.getByRole('button', { name: 'Écrire' }));
  const pane = await screen.findByRole('region', { name: 'Nouveau message' });
  await findFromPicker(pane);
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
  it('opens as a floating window, from the default sender, with the mockup fields', async () => {
    const { pane } = await openNew();
    expect(await currentFrom(pane)).toBe('selfhostr · noe@selfhostr.test');
    expect(within(pane).getByRole('combobox', { name: 'À' })).toBe(document.activeElement);
    expect(within(pane).getByRole('textbox', { name: 'Objet' })).toBeTruthy();
    expect(within(pane).getByRole('toolbar', { name: 'Mise en forme' })).toBeTruthy();
    for (const name of [
      'Gras',
      'Italique',
      'Souligné',
      'Liste à puces',
      'Liste numérotée',
      'Plus de mise en forme',
    ]) {
      expect(within(pane).getByRole('button', { name })).toBeTruthy();
    }
    expect(within(pane).queryByRole('combobox', { name: 'Cc' })).toBeNull();
    // The assistant is live, its button in the foot of the window, an icon like the others, none in the header;
    // the own-window button is the icon beside Écrire.
    const ai = within(pane).getByRole('button', { name: 'Assistant IA' });
    expect(ai.getAttribute('aria-disabled')).toBeNull();
    // an icon only, no written label
    expect(ai.textContent).toBe('');
    expect(ai.querySelector('svg')).toBeTruthy();
    const footer = pane.querySelector('footer') as HTMLElement;
    expect(footer.contains(ai)).toBe(true);
    expect(pane.querySelector('header')?.querySelector('[aria-label="Rédiger avec l\'IA"]')).toBeNull();
    expect(within(pane).queryByRole('button', { name: 'Assistant' })).toBeNull();
    expect(within(pane).getByRole('button', { name: 'Ouvrir dans une nouvelle fenêtre' })).toBeTruthy();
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
    expect(within(pane).getByRole('alert').textContent).toBe('Ajoutez au moins un destinataire.');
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
    const bar = screen.getByText('Message envoyé').parentElement as HTMLElement;
    await userEvent.click(within(bar).getByRole('button', { name: "Annuler l'envoi" }));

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
    expect((composeState.sends[0] as Sent).undoSeconds).toBe(1);
    expect(await screen.findByText('Message envoyé')).toBeTruthy();
    expect(screen.queryByRole('button', { name: "Annuler l'envoi" })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Envoyer' })).toBeNull();
  });

  it('a send that may have left says to check Sent, not that it failed', async () => {
    server.use(
      http.post(`*${route('mailSend.send').path}`, () =>
        HttpResponse.json(
          { error: 'This message may already have been sent.', code: 'check_sent' },
          { status: 409 },
        ),
      ),
    );
    const { pane } = await openNew();
    await addTo('mathieu@selfhostr.test');
    await addSubject();
    await userEvent.click(within(pane).getByRole('button', { name: /^Envoyer/ }));
    expect((await within(pane).findByRole('alert')).textContent).toBe(
      'Le message est peut-être parti : vérifiez Envoyés.',
    );
  });

  it('Envoyer on the notice sends the held message at once, without waiting for the delay', async () => {
    const sentNow: string[] = [];
    server.use(
      http.post('*/api/mail/send/:id/now', ({ params }) => {
        sentNow.push(String(params.id));
        return HttpResponse.json({ status: 'sending', started: true });
      }),
    );
    const { pane } = await openNew();
    await addTo('mathieu@selfhostr.test');
    await addSubject();
    await userEvent.click(within(pane).getByRole('button', { name: /^Envoyer/ }));
    await waitFor(() => expect(composeState.sends).toHaveLength(1));
    const bar = (await screen.findByText('Message envoyé')).parentElement as HTMLElement;
    await userEvent.click(within(bar).getByRole('button', { name: 'Envoyer' }));
    await waitFor(() => expect(sentNow).toHaveLength(1));
    // The notice is done with, and nothing was cancelled.
    await waitFor(() => expect(screen.queryByText('Message envoyé')).toBeNull());
    expect(screen.queryByRole('region', { name: 'Nouveau message' })).toBeNull();
  });

  it('Envoyer plus tard schedules the send', async () => {
    const { pane } = await openNew();
    await addTo('mathieu@selfhostr.test');
    await addSubject();
    await sendLater(pane, 'Demain matin, 8:00');
    await waitFor(() => expect(composeState.scheduled).toHaveLength(1));
    const body = composeState.scheduled[0] as { sendAt: string; clientKey: string; to: string[] };
    expect(new Date(body.sendAt).getTime()).toBe(new Date(2026, 11, 1, 8, 0).getTime());
    expect(body.to).toEqual(['mathieu@selfhostr.test']);
    expect(body.clientKey).toMatch(/^[0-9a-f-]{36}$/);
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Nouveau message' })).toBeNull());
    expect(await screen.findByText(/^Envoi programmé/)).toBeTruthy();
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
  beforeEach(() => {
    resetAiMock({}, 0);
    resetDock();
  });

  async function openAssistant(pane: HTMLElement) {
    await userEvent.click(within(pane).getByRole('button', { name: 'Assistant IA' }));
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

  it('has no line about the provider under the menu', async () => {
    const { pane } = await openNew();
    const dialog = await openAssistant(pane);
    expect(within(dialog).queryByText(/Le texte (part chez|reste sur)/)).toBeNull();
    expect(within(dialog).queryByText(/OpenAI/)).toBeNull();
  });

  describe('Assistant, the first entry of the AI menu: the one Assistant column, about the draft', () => {
    beforeEach(() => {
      chatRequests.length = 0;
      setChatPace(0);
    });
    afterEach(() => setChatPace(10));

    async function openChat(pane: HTMLElement) {
      const dialog = await openAssistant(pane);
      await userEvent.click(within(dialog).getByRole('menuitem', { name: /^Demander à l'assistant/ }));
      return screen.findByRole('region', { name: 'Assistant' });
    }
    const field = (chat: HTMLElement) =>
      within(chat).getByRole('textbox', { name: 'Votre demande à l’assistant' });

    it('opens from the first entry of the AI menu, in the Assistant column outside the window', async () => {
      const { pane } = await openNew();
      await userEvent.type(within(pane).getByRole('textbox', { name: 'Objet' }), 'Devis');
      const dialog = await openAssistant(pane);
      const items = within(dialog).getAllByRole('menuitem');
      expect(items.map((i) => i.textContent?.split(/(?=Une conversation)/)[0])).toEqual([
        expect.stringMatching(/^❝Demander à l'assistant/),
        expect.stringMatching(/^✦Améliorer/),
        expect.stringMatching(/^−Raccourcir/),
        expect.stringMatching(/^✓Corriger/),
      ]);
      expect(within(dialog).queryByText(/Changer le ton/)).toBeNull();
      await userEvent.click(items[0] as HTMLElement);
      const chat = await screen.findByRole('region', { name: 'Assistant' });
      expect(chat.id).toBe('assistant-dock');
      expect(pane.contains(chat)).toBe(false);
      expect(chat.textContent).toContain('Brouillon « Devis »');
      expect(chat.textContent).not.toContain('L’assistant lit votre brouillon');
      await waitFor(() => expect(document.activeElement).toBe(field(chat)));
      // One panel: there is no conversation of Écrire's own.
      expect(screen.getAllByRole('region', { name: /^Assistant/ })).toHaveLength(1);
    });

    it('sends the draft with each message, streams the answer, and inserts it only when asked', async () => {
      const { pane } = await openNew();
      await userEvent.type(within(pane).getByRole('textbox', { name: 'Objet' }), 'Devis');
      await userEvent.click(bodyEditor());
      await userEvent.keyboard('Bonjour Mathieu');
      const chat = await openChat(pane);
      await userEvent.type(field(chat), 'Propose une suite{Enter}');
      await within(chat).findByRole('button', { name: 'Insérer' });
      expect(chatRequests).toHaveLength(1);
      expect(chatRequests[0]).toEqual({
        messages: [{ role: 'user', content: 'Propose une suite' }],
        context: { draft: { subject: 'Devis', text: 'Bonjour Mathieu', to: [] }, replyTo: null },
      });
      // Entrée in the chat is not Entrée in the message: nothing left, nothing inserted.
      expect(composeState.sends).toHaveLength(0);
      expect(bodyEditor().textContent).toBe('Bonjour Mathieu');
      // The draft changes, and the next message carries the whole conversation and the new text.
      await userEvent.click(bodyEditor());
      await userEvent.keyboard(' !');
      await userEvent.type(field(chat), 'Plus court{Control>}{Enter}{/Control}');
      await waitFor(() => expect(chatRequests).toHaveLength(2));
      expect(chatRequests[1]?.messages.map((m) => m.role)).toEqual(['user', 'assistant', 'user']);
      expect(chatRequests[1]?.context.draft?.text).toMatch(/Bonjour Mathieu/);
      expect(chatRequests[1]?.context.draft?.text).toContain('!');
      expect(composeState.sends).toHaveLength(0);
      await waitFor(() => expect(within(chat).getAllByRole('button', { name: 'Insérer' })).toHaveLength(2));
      await userEvent.click(within(chat).getAllByRole('button', { name: 'Insérer' })[1] as HTMLElement);
      await waitFor(() => expect(bodyEditor().textContent).toMatch(/Voici une proposition/));
      // Inserted, not replaced: what was written is still there.
      expect(bodyEditor().textContent).toContain('Bonjour Mathieu');
      expect(within(chat).getByText('Texte inséré dans le brouillon.')).toBeTruthy();
    });

    it('replaces the whole draft with an answer on Remplacer le brouillon', async () => {
      const { pane } = await openNew();
      await userEvent.click(bodyEditor());
      await userEvent.keyboard('ok jeudi');
      const chat = await openChat(pane);
      await userEvent.type(field(chat), 'Rends-le plus poli{Enter}');
      await within(chat).findByRole('button', { name: 'Remplacer le brouillon' });
      expect(chatRequests[0]?.messages).toEqual([{ role: 'user', content: 'Rends-le plus poli' }]);
      expect(bodyEditor().textContent).toBe('ok jeudi');
      await userEvent.type(field(chat), 'Réponds que je suis d’accord pour jeudi{Enter}');
      await waitFor(() =>
        expect(within(chat).getAllByRole('button', { name: 'Remplacer le brouillon' })).toHaveLength(2),
      );
      await userEvent.click(
        within(chat).getAllByRole('button', { name: 'Remplacer le brouillon' })[1] as HTMLElement,
      );
      await waitFor(() =>
        expect(bodyEditor().textContent).toBe(
          'Bonjour,C’est d’accord pour jeudi, je serai là.Belle journée,',
        ),
      );
      expect(within(chat).getByText('Brouillon remplacé.')).toBeTruthy();
    });

    it('keeps the conversation while writing when the panel closes and opens again', async () => {
      const { pane } = await openNew();
      let chat = await openChat(pane);
      await userEvent.type(field(chat), 'Rends-le plus poli{Enter}');
      await within(chat).findByRole('button', { name: 'Remplacer le brouillon' });
      await userEvent.click(within(chat).getByRole('button', { name: 'Fermer' }));
      expect(screen.queryByRole('region', { name: 'Assistant' })).toBeNull();
      expect(document.activeElement).toBe(within(pane).getByRole('button', { name: 'Assistant IA' }));
      chat = await openChat(pane);
      expect(within(chat).getByText('Rends-le plus poli')).toBeTruthy();
      expect(within(chat).getByText(/Merci beaucoup pour votre message/)).toBeTruthy();
    });

    it('stops an answer on Arrêter and keeps what was written', async () => {
      setChatPace(40);
      const { pane } = await openNew();
      const chat = await openChat(pane);
      await userEvent.type(field(chat), 'Propose une suite{Enter}');
      await within(chat).findByText(/Voici/);
      await userEvent.click(within(chat).getByRole('button', { name: 'Arrêter' }));
      expect(within(chat).queryByRole('button', { name: 'Arrêter' })).toBeNull();
      expect(within(chat).getByRole('button', { name: 'Envoyer' })).toBeTruthy();
      const kept = within(chat).getByText(/Voici/).textContent ?? '';
      await new Promise((r) => setTimeout(r, 200));
      expect(within(chat).getByText(/Voici/).textContent).toBe(kept);
    });

    it('gives the message being answered with the draft', async () => {
      await renderApp('/mail');
      act(() => useCompose.getState().openCompose({ mode: 'reply', messageId: message.id }));
      await findFromPicker(document.body, 3000);
      const pane = screen.getByRole('region', { name: 'Réponse' });
      const chat = await openChat(pane);
      await userEvent.type(field(chat), 'Réponds{Enter}');
      await within(chat).findByRole('button', { name: 'Insérer' });
      expect(within(chat).getByText(/Je lis aussi le message/)).toBeTruthy();
      expect(chatRequests[0]?.context.replyTo).toEqual({ messageId: message.id });
    });

    it('says when the assistant is unreachable and asks again on Réessayer', async () => {
      const { pane } = await openNew();
      const chat = await openChat(pane);
      await userEvent.type(field(chat), 'panne{Enter}');
      expect((await within(chat).findByRole('alert')).textContent).toMatch(/injoignable/);
      expect(within(chat).getByRole('button', { name: 'Réessayer' })).toBeTruthy();
    });

    it('sends to the settings when the key is missing', async () => {
      const { pane } = await openNew();
      const chat = await openChat(pane);
      await userEvent.type(field(chat), 'sans clé{Enter}');
      expect((await within(chat).findByRole('alert')).textContent).toMatch(
        /choisissez un fournisseur et sa clé/,
      );
      expect(within(chat).getByRole('link', { name: "Ouvrir les réglages de l'assistant" })).toBeTruthy();
    });

    it('counts a quota down before Réessayer', async () => {
      const { pane } = await openNew();
      const chat = await openChat(pane);
      await userEvent.type(field(chat), 'quota{Enter}');
      expect((await within(chat).findByRole('alert')).textContent).toMatch(/Quota atteint/);
      expect(within(chat).getByRole('timer').textContent).toBe('Réessayez dans 1:30.');
      expect(within(chat).getByRole('button', { name: 'Réessayer' }).hasAttribute('disabled')).toBe(true);
    });

    it('says the assistant is off, with the way to turn it on, rather than failing', async () => {
      resetAiMock({ enabled: false }, 0);
      const { pane } = await openNew();
      const dialog = await openAssistant(pane);
      expect(
        await within(dialog).findByText("L'assistant IA est désactivé : rien n'est envoyé."),
      ).toBeTruthy();
      expect(within(dialog).getByRole('link', { name: 'Activer dans les réglages' })).toBeTruthy();
      expect(within(dialog).queryByRole('menuitem')).toBeNull();
      // Ctrl J opens the column all the same, which says so too and sends nothing.
      await userEvent.keyboard('{Escape}');
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Assistant IA' })).toBeNull());
      fireEvent.keyDown(window, { key: 'j', ctrlKey: true });
      const chat = await screen.findByRole('region', { name: 'Assistant' });
      expect(await within(chat).findByText("L'assistant IA est désactivé : rien n'est envoyé.")).toBeTruthy();
      expect(within(chat).queryByRole('textbox')).toBeNull();
      expect(chatRequests).toHaveLength(0);
    });

    it('offers no Assistant where the server offers no assistant', async () => {
      resetAiMock({ providers: [], enabled: false }, 0);
      const { pane } = await openNew();
      const dialog = await openAssistant(pane);
      await within(dialog).findByText("L'assistant IA est désactivé par l'administrateur.");
      expect(within(dialog).queryByRole('menuitem')).toBeNull();
      expect(within(pane).queryByRole('button', { name: 'Assistant' })).toBeNull();
    });

    it('closes with Écrire', async () => {
      const { pane } = await openNew();
      await openChat(pane);
      act(() => useCompose.getState().closeCompose(currentSession()?.key ?? -1));
      await waitFor(() => expect(screen.queryByRole('region', { name: 'Assistant' })).toBeNull());
    });

    it('closes with Échap without closing the message', async () => {
      const { pane } = await openNew();
      const chat = await openChat(pane);
      await userEvent.type(field(chat), 'x{Escape}');
      expect(screen.queryByRole('region', { name: 'Assistant' })).toBeNull();
      expect(screen.getByRole('region', { name: 'Nouveau message' })).toBeTruthy();
    });
  });
});

describe('Envoyer and its menu', () => {
  it('shows a plain Envoyer, without the keyboard hint, and a chevron with the other ways', async () => {
    const { pane } = await openNew();
    expect(within(pane).getByRole('button', { name: 'Envoyer' }).textContent).toBe('Envoyer');
    await userEvent.click(within(pane).getByRole('button', { name: 'Autres façons d’envoyer' }));
    expect(await screen.findByRole('menuitem', { name: 'Envoyer plus tard' })).toBeTruthy();
    // Encrypting and « Signer » are options of the message, in « … ».
    expect(screen.queryByRole('menuitem', { name: /^Envoyer chiffré/ })).toBeNull();
    expect(within(pane).queryByRole('button', { name: /Signer/ })).toBeNull();
  });

  it('says the hour of each quick choice of Envoyer plus tard', async () => {
    const { pane } = await openNew();
    await userEvent.click(within(pane).getByRole('button', { name: 'Autres façons d’envoyer' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Envoyer plus tard' }));
    const later = await screen.findByRole('menu', { name: 'Envoyer plus tard' });
    expect(
      within(later)
        .getAllByRole('menuitem')
        .map((i) => i.textContent),
    ).toEqual(['Dans 1 heure', 'Demain matin, 8:00', 'Lundi matin, 8:00', 'Choisir une date et une heure']);
  });

  it('Dans 1 heure schedules one hour from now', async () => {
    const { pane } = await openNew();
    await addTo('mathieu@selfhostr.test');
    await addSubject();
    await sendLater(pane, 'Dans 1 heure');
    await waitFor(() => expect(composeState.scheduled).toHaveLength(1));
    const body = composeState.scheduled[0] as { sendAt: string };
    expect(new Date(body.sendAt).getTime()).toBe(new Date(2026, 10, 30, 10, 0).getTime());
  });

  it('Choisir une date et une heure schedules the moment typed', async () => {
    const { pane } = await openNew();
    await addTo('mathieu@selfhostr.test');
    await addSubject();
    await userEvent.click(within(pane).getByRole('button', { name: 'Autres façons d’envoyer' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Envoyer plus tard' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Choisir une date et une heure' }));
    const dialog = await screen.findByRole('dialog', { name: "Programmer l'envoi" });
    const field = within(dialog).getByLabelText('Date et heure');
    fireEvent.change(field, { target: { value: '2026-12-24T17:30' } });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Programmer' }));
    await waitFor(() => expect(composeState.scheduled).toHaveLength(1));
    expect(new Date((composeState.scheduled[0] as { sendAt: string }).sendAt).getTime()).toBe(
      new Date(2026, 11, 24, 17, 30).getTime(),
    );
  });
});

describe('the sender picker', () => {
  it('is the app’s own list, and a choice changes the sender', async () => {
    const { pane } = await openNew();
    expect(within(pane).queryByRole('combobox', { name: 'De' })).toBeNull();
    const other = fx.accounts[0];
    await pickFrom(`${other?.name} · ${other?.email_address}`);
    expect(await currentFrom(pane)).toBe(`${other?.name} · ${other?.email_address}`);
  });
});

describe('a selection pasted from the reading frame', () => {
  const clipboard = (html: string) => ({
    clipboardData: { getData: (type: string) => (type === 'text/html' ? html : ''), files: [], items: [] },
  });
  const frameHtml = '<p>vu</p><img src="/api/mail/inline/ab12?s=sig">';

  it('keeps its pictures as data pictures, and cannot be sent while one is still being fetched', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    server.use(
      http.get('*/api/mail/inline/:hash', async () => {
        await gate;
        return new HttpResponse(new Uint8Array([137, 80, 78, 71]), {
          headers: { 'Content-Type': 'image/png' },
        });
      }),
    );
    const { pane } = await openNew();
    await addTo('sophie.martin@perso.test');
    await addSubject();
    fireEvent.paste(bodyEditor(), clipboard(frameHtml));
    await userEvent.click(within(pane).getByRole('button', { name: /^Envoyer/ }));
    expect(await within(pane).findByText(/Attendez la fin de l’ajout des pièces jointes/)).toBeTruthy();
    expect(composeState.sends).toHaveLength(0);
    release();
    await waitFor(() => expect(bodyEditor().querySelector('img[src^="data:image/png"]')).toBeTruthy());
    await userEvent.click(within(pane).getByRole('button', { name: /^Envoyer/ }));
    await waitFor(() => expect(composeState.sends).toHaveLength(1));
    expect((composeState.sends[0] as Sent).body).not.toContain('/api/mail/inline');
  });

  it('drops a picture that cannot be fetched, and says so, rather than keep a dead address', async () => {
    server.use(http.get('*/api/mail/inline/:hash', () => new HttpResponse(null, { status: 404 })));
    const { pane } = await openNew();
    fireEvent.paste(bodyEditor(), clipboard(frameHtml));
    expect(await within(pane).findByRole('alert')).toBeTruthy();
    expect(bodyEditor().querySelector('img[src]')).toBeNull();
    expect(bodyEditor().textContent).toContain('vu');
  });
});

describe('Écrire in a window of its own', () => {
  it('the icon beside Écrire opens an empty message there at once, with no menu', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue({} as Window);
    await renderApp('/mail');
    expect(screen.queryByRole('button', { name: 'Options du nouveau message' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Ouvrir dans une nouvelle fenêtre' }));
    expect(screen.queryByRole('menu')).toBeNull();
    expect(open).toHaveBeenCalledTimes(1);
    expect(String(open.mock.calls[0]?.[0])).toBe('/compose?new=1');
    // the floating window did not open here
    expect(currentSession()).toBeNull();
    open.mockRestore();
  });
});

describe('reply and forward', () => {
  async function openWith(mode: 'reply' | 'replyAll' | 'forward', title: string) {
    await renderApp('/mail');
    act(() => useCompose.getState().openCompose({ mode, messageId: message.id }));
    await findFromPicker(document.body, 3000);
    return screen.getByRole('region', { name: title });
  }

  it('Répondre answers the sender, quotes the original and threads the reply', async () => {
    const pane = await openWith('reply', 'Réponse');
    expect(within(pane).getByRole('button', { name: 'Retirer Mathieu' })).toBeTruthy();
    expect(within(pane).queryByRole('button', { name: 'Retirer Sophie Martin' })).toBeNull();
    expect((within(pane).getByRole('textbox', { name: 'Objet' }) as HTMLInputElement).value).toBe(
      'Re: shadow run G3',
    );
    // The original is folded under the text, and opens in a frame where it can be edited.
    await userEvent.click(within(pane).getByRole('button', { name: "Afficher le message d'origine" }));
    const original = within(pane).getByRole('region', { name: "Message d'origine, modifiable" });
    const frame = original.querySelector('iframe');
    expect(frame?.getAttribute('sandbox')).toBe('allow-same-origin');
    expect(frame?.getAttribute('srcdoc')).toContain('deux remarques');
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

  describe('an original with HTML, an inline logo and files', () => {
    const quoteCalls: string[] = [];
    beforeEach(() => {
      quoteCalls.length = 0;
      server.use(
        http.get(`*${route('mail.getBody').path}`, ({ params }) =>
          params.id === message.id
            ? HttpResponse.json({
                ...messageBody,
                html: '<p>Bonjour</p><img src="data:image/png;base64,iVBORw0KGgo=">',
                attachments: [
                  { part: '2', filename: 'mesures.csv', type: 'text/csv', size: 2048 },
                  // Apple Mail sends a photo the HTML does not show as inline: it is a file all the same.
                  { part: '3', filename: 'photo.jpg', type: 'image/jpeg', size: 4096, disposition: 'inline' },
                ],
              })
            : undefined,
        ),
        http.get(`*${route('mailSend.getQuote').path}`, ({ params }) => {
          quoteCalls.push(String(params.id));
          return HttpResponse.json({
            html: '<p>Bonjour</p><img src="cid:logo@orig.test">',
            inline: [{ part: '1.2', contentId: 'logo@orig.test', type: 'image/png', size: 1000 }],
          });
        }),
      );
    });

    it('Transférer quotes the HTML with its cid image, sends the logo under its Content-ID and every file', async () => {
      const pane = await openWith('forward', 'Transfert');
      const files = within(pane).getByRole('list', { name: 'Pièces jointes' });
      // The files are chips; the logo of the quote is not one.
      expect(
        within(files)
          .getAllByRole('listitem')
          .map((li) => li.textContent),
      ).toEqual([expect.stringContaining('mesures.csv'), expect.stringContaining('photo.jpg')]);
      // One can be removed before sending.
      await userEvent.click(within(files).getByRole('button', { name: 'Retirer mesures.csv' }));
      await addTo('sophie.martin@perso.test');
      await userEvent.click(within(pane).getByRole('button', { name: /^Envoyer/ }));
      await waitFor(() => expect(composeState.sends).toHaveLength(1));
      const sent = composeState.sends[0] as Sent;
      expect(quoteCalls).toEqual([message.id]);
      expect(sent.quotedBodyHtml).toContain('<img src="cid:logo@orig.test">');
      expect(sent.forwardedAttachments).toEqual([
        { messageId: message.id, part: '1.2', contentId: 'logo@orig.test' },
        { messageId: message.id, part: '3' },
      ]);
    });

    it('Répondre keeps the inline logo of the quote, never the files', async () => {
      const pane = await openWith('reply', 'Réponse');
      expect(within(pane).queryByRole('list', { name: 'Pièces jointes' })).toBeNull();
      await userEvent.click(within(pane).getByRole('button', { name: /^Envoyer/ }));
      await waitFor(() => expect(composeState.sends).toHaveLength(1));
      const sent = composeState.sends[0] as Sent;
      expect(sent.quotedBodyHtml).toContain('<blockquote');
      expect(sent.quotedBodyHtml).toContain('<img src="cid:logo@orig.test">');
      expect(sent.forwardedAttachments).toEqual([
        { messageId: message.id, part: '1.2', contentId: 'logo@orig.test' },
      ]);
    });

    it('Répondre à tous keeps the inline logo of the quote too', async () => {
      const pane = await openWith('replyAll', 'Réponse');
      await userEvent.click(within(pane).getByRole('button', { name: /^Envoyer/ }));
      await waitFor(() => expect(composeState.sends).toHaveLength(1));
      const sent = composeState.sends[0] as Sent;
      expect(sent.quotedBodyHtml).toContain('<img src="cid:logo@orig.test">');
      expect(sent.forwardedAttachments).toEqual([
        { messageId: message.id, part: '1.2', contentId: 'logo@orig.test' },
      ]);
    });

    it('a forward saved as a draft keeps the files and the logo', async () => {
      const pane = await openWith('forward', 'Transfert');
      await userEvent.type(within(pane).getByRole('textbox', { name: 'Objet' }), ' (copie)');
      await waitFor(() => expect(composeState.drafts).toHaveLength(1), { timeout: AUTOSAVE_MS + 2000 });
      expect(composeState.drafts[0]).toMatchObject({
        quotedBodyHtml: expect.stringContaining('cid:logo@orig.test'),
        forwardedAttachments: [
          { messageId: message.id, part: '1.2', contentId: 'logo@orig.test' },
          { messageId: message.id, part: '2' },
          { messageId: message.id, part: '3' },
        ],
      });
    }, 15_000);

    it('a quote that does not come is told, and the original is quoted as text', async () => {
      server.use(
        http.get(`*${route('mailSend.getQuote').path}`, () =>
          HttpResponse.json({ error: 'Could not fetch the message' }, { status: 502 }),
        ),
      );
      const pane = await openWith('forward', 'Transfert');
      expect(within(pane).getByText(/cité en texte, sans ses images/)).toBeTruthy();
      await addTo('sophie.martin@perso.test');
      await userEvent.click(within(pane).getByRole('button', { name: /^Envoyer/ }));
      await waitFor(() => expect(composeState.sends).toHaveLength(1));
      const sent = composeState.sends[0] as Sent;
      expect(sent.quotedBodyHtml).not.toContain('<img');
      expect(sent.forwardedAttachments).toEqual([
        { messageId: message.id, part: '2' },
        { messageId: message.id, part: '3' },
      ]);
    }, 15_000);

    it('files over the 25 MB of a message stop the send with a clear message', async () => {
      server.use(
        http.get(`*${route('mail.getBody').path}`, ({ params }) =>
          params.id === message.id
            ? HttpResponse.json({
                ...messageBody,
                attachments: [
                  { part: '2', filename: 'film.mov', type: 'video/quicktime', size: 30 * 1024 * 1024 },
                ],
              })
            : undefined,
        ),
      );
      const pane = await openWith('forward', 'Transfert');
      await addTo('sophie.martin@perso.test');
      await userEvent.click(within(pane).getByRole('button', { name: /^Envoyer/ }));
      expect(await within(pane).findByText(/Les pièces jointes font 30 Mo, plus que les 25 Mo/)).toBeTruthy();
      expect(composeState.sends).toHaveLength(0);
    });
  });
  describe('the pictures of the body it asks for', () => {
    const asked: { id: string; inline: string | null }[] = [];
    beforeEach(() => {
      asked.length = 0;
      server.use(
        http.get(`*${route('mail.getBody').path}`, ({ params, request }) => {
          asked.push({
            id: String(params.id),
            inline: new URL(request.url).searchParams.get('inlineImages'),
          });
          return params.id === message.id ? HttpResponse.json(messageBody) : undefined;
        }),
      );
    });

    it('a reply reads the body as the reading pane does, so that both share one cached answer', async () => {
      await openWith('reply', 'Réponse');
      await waitFor(() => expect(asked.length).toBeGreaterThan(0));
      expect(asked.every((a) => a.inline === 'url')).toBe(true);
    });

    it('a draft reopened asks for its pictures inside the HTML: it is saved and sent as it stands', async () => {
      await renderApp('/mail');
      act(() => useCompose.getState().openCompose({ mode: 'draft', messageId: message.id }));
      await waitFor(() => expect(asked.length).toBeGreaterThan(0));
      expect(asked.every((a) => a.inline === null)).toBe(true);
    });
  });
});
