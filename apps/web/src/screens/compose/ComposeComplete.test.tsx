// The complete composer in the app: recent recipients, invalid addresses, chips moved between rows, the
// signature of the identity, files with progress and cancel, drops, checks before sending, drafts
// reopened from the Drafts folder, mailto links and the palette.
import { route } from '@plimail/client';
import { act, createEvent, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { composeState, resetComposeMock } from '../../mocks/compose.ts';
import * as fx from '../../mocks/fixtures.ts';
import { server } from '../../mocks/server.ts';
import { emitCommand } from '../../palette/bus.ts';
import { t } from '../../strings.ts';
import { findFromPicker, pickFrom, sendLater } from '../../test/fromPicker.ts';
import { renderApp } from '../../test/renderApp.tsx';
import { CHIP_TYPE } from './Recipients.tsx';
import { forgetRecents, rememberRecipients } from './recents.ts';
import { currentSession, useCompose } from './store.ts';

const selfhostr = fx.accounts[1];
if (!selfhostr) throw new Error('fixtures');

type Sent = {
  to: string[];
  cc?: string[];
  subject: string;
  body: string;
  editedSignature?: string;
  attachments?: { filename: string; content: string }[];
  draft?: { uid: number; folder: string; accountId: string };
};

// jsdom lays nothing out: the list's scroll box gets a height so that the virtualizer draws its rows.
const clientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight');
afterAll(() => {
  if (clientHeight) Object.defineProperty(HTMLElement.prototype, 'clientHeight', clientHeight);
});

beforeAll(async () => {
  // Écrire is a lazy chunk (Tiptap): the first test would otherwise pay its cold transform inside a
  // findBy window, which a loaded CI runner can stretch past any timeout. Load it once, up front.
  await import('./ComposePane.tsx');
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 900 });
  Element.prototype.scrollTo ??= () => {};
  const empty = () => Object.assign([], { item: () => null }) as unknown as DOMRectList;
  Range.prototype.getClientRects = empty;
  Range.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 0, 0);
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
  resetComposeMock();
  localStorage.clear();
  forgetRecents();
  useCompose.setState({ sessions: [], toast: null });
});
afterEach(() => {
  vi.restoreAllMocks();
  useCompose.setState({ sessions: [], toast: null });
});

async function openNew() {
  const view = await renderApp('/mail');
  await userEvent.click(screen.getByRole('button', { name: 'Écrire' }));
  const pane = await screen.findByRole('region', { name: 'Nouveau message' }, { timeout: 5000 });
  await findFromPicker(pane, 5000);
  return { ...view, pane };
}

async function addTo(text: string) {
  await userEvent.type(screen.getByRole('combobox', { name: 'À' }), `${text}{Enter}`);
}

/** The pane once its form is there (the loading one is another element). */
async function formPane(name = 'Nouveau message') {
  await findFromPicker(document.body, 3000);
  return screen.getByRole('region', { name });
}

async function subject(text: string) {
  await userEvent.type(screen.getByRole('textbox', { name: 'Objet' }), text);
}

/** A DataTransfer good enough for jsdom, which has none. */
function transfer(files: File[] = [], data: Record<string, string> = {}) {
  const store = new Map(Object.entries(data));
  return {
    files,
    get types() {
      return [...(files.length ? ['Files'] : []), ...store.keys()];
    },
    getData: (k: string) => store.get(k) ?? '',
    setData: (k: string, v: string) => void store.set(k, v),
    dropEffect: 'none',
    effectAllowed: 'all',
  };
}

describe('recipients', () => {
  it('suggests recent recipients first, as you type', async () => {
    rememberRecipients([{ email: 'claire@atelier.test', name: 'Claire Rochat' }]);
    const { pane } = await openNew();
    await userEvent.type(within(pane).getByRole('combobox', { name: 'À' }), 'cla');
    const option = await screen.findByRole('option', { name: /Claire Rochat/ });
    expect(option.textContent).toContain('Récent');
    await userEvent.click(option);
    expect(within(pane).getByRole('button', { name: 'Retirer Claire Rochat' })).toBeTruthy();
  });

  it('remembers who a message went to', async () => {
    const { pane } = await openNew();
    await addTo('Claire <claire@atelier.test>');
    await subject('Devis');
    await userEvent.click(within(pane).getByRole('button', { name: /^Envoyer/ }));
    await waitFor(() => expect(composeState.sends).toHaveLength(1));
    expect(JSON.parse(localStorage.getItem('plimail.compose.recents') ?? '[]')).toEqual([
      { email: 'claire@atelier.test', name: 'Claire' },
    ]);
  });

  it('marks what is not an address, and does not send', async () => {
    const { pane } = await openNew();
    const to = within(pane).getByRole('combobox', { name: 'À' });
    await userEvent.type(to, 'mathieu@selfhostr{Enter}');
    expect(to.getAttribute('aria-describedby')).toBeTruthy();
    expect(within(pane).getByText('Adresse non valide')).toBeTruthy();
    await subject('Point');
    await userEvent.click(within(pane).getByRole('button', { name: /^Envoyer/ }));
    expect(within(pane).getByRole('alert').textContent).toBe('Adresse non reconnue : mathieu@selfhostr');
    expect(composeState.sends).toHaveLength(0);
    await userEvent.type(to, '.test{Enter}');
    expect(within(pane).queryByText('Adresse non valide')).toBeNull();
    expect(within(pane).getByRole('button', { name: 'Retirer mathieu@selfhostr.test' })).toBeTruthy();
  });

  it('moves a chip dragged from À to Cc', async () => {
    const { pane } = await openNew();
    await addTo('Mathieu <mathieu@selfhostr.test>');
    await userEvent.click(within(pane).getByRole('button', { name: 'Cc Cci' }));
    const chip = within(pane).getByRole('button', { name: 'Retirer Mathieu' }).parentElement as HTMLElement;
    const dt = transfer();
    fireEvent.dragStart(chip, { dataTransfer: dt });
    expect(dt.types).toContain(CHIP_TYPE);
    const ccRow = pane.querySelector('[data-field="cc"]') as HTMLElement;
    fireEvent.dragOver(ccRow, { dataTransfer: dt });
    fireEvent.drop(ccRow, { dataTransfer: dt });
    await subject('Point');
    await userEvent.click(within(pane).getByRole('button', { name: /^Envoyer/ }));
    // No recipient left in À: sending says so.
    expect(within(pane).getByRole('alert').textContent).toBe('Ajoutez au moins un destinataire.');
    expect(ccRow.textContent).toContain('Mathieu');
  });
});

describe('signature', () => {
  const withSignatures = () =>
    server.use(
      http.get(`*${route('accounts.list').path}`, () =>
        HttpResponse.json(
          fx.accounts.map((a) =>
            a.id === selfhostr.id
              ? { ...a, signature: '<p>Noé Martin<br>selfhostr</p>', signature_enabled: true }
              : { ...a, signature: '<p>Noé, perso</p>', signature_enabled: false },
          ),
        ),
      ),
    );

  it("shows the identity's, follows a change of sender, and can be removed", async () => {
    withSignatures();
    const { pane } = await openNew();
    const sig = await within(pane).findByRole('region', { name: 'Signature' });
    expect(sig.textContent).toContain('Noé Martin\nselfhostr');
    // Perso has its signature turned off: none is shown, and none will be added.
    await pickFrom(`${fx.accounts[0]?.name} · ${fx.accounts[0]?.email_address}`);
    expect(within(pane).queryByRole('region', { name: 'Signature' })).toBeNull();
    await addTo('mathieu@selfhostr.test');
    await subject('Point');
    await userEvent.click(within(pane).getByRole('button', { name: /^Envoyer/ }));
    await waitFor(() => expect(composeState.sends).toHaveLength(1));
    expect((composeState.sends[0] as Sent).editedSignature).toBe('');
  });

  it('lets the server add it when kept', async () => {
    withSignatures();
    const { pane } = await openNew();
    await within(pane).findByRole('region', { name: 'Signature' });
    await addTo('mathieu@selfhostr.test');
    await subject('Point');
    await userEvent.click(within(pane).getByRole('button', { name: /^Envoyer/ }));
    await waitFor(() => expect(composeState.sends).toHaveLength(1));
    expect(composeState.sends[0]).not.toHaveProperty('editedSignature');
  });

  it('sends none once removed', async () => {
    withSignatures();
    const again = await openNew();
    await within(again.pane).findByRole('region', { name: 'Signature' });
    await userEvent.click(within(again.pane).getByRole('button', { name: 'Retirer la signature' }));
    expect(within(again.pane).getByRole('button', { name: 'Ajouter la signature' })).toBeTruthy();
    await addTo('mathieu@selfhostr.test');
    await subject('Point');
    await userEvent.click(within(again.pane).getByRole('button', { name: /^Envoyer/ }));
    await waitFor(() => expect(composeState.sends).toHaveLength(1));
    expect((composeState.sends[0] as Sent).editedSignature).toBe('');
  });
});

describe('writing defaults', () => {
  function withFont() {
    server.use(
      http.get(`*${route('auth.getPreferences').path}`, () =>
        HttpResponse.json({
          ...fx.preferences,
          defaultSender: `account:${fx.accounts[1]?.id}`,
          composeFontFamily: 'Georgia, serif',
          composeFontSize: '16px',
          composeFontColor: '#188038',
        }),
      ),
    );
  }

  it('shows them in the editor and sends them as the style of the body', async () => {
    withFont();
    const { pane } = await openNew();
    const body = within(pane).getByRole('textbox', { name: t.composer.body });
    expect(body.style.fontFamily).toContain('Georgia');
    expect(body.style.fontSize).toBe('16px');
    expect(body.style.color).toBe('rgb(24, 128, 56)');
    await addTo('mathieu@selfhostr.test');
    await subject('Point');
    await userEvent.click(within(pane).getByRole('button', { name: /^Envoyer/ }));
    await waitFor(() => expect(composeState.sends).toHaveLength(1));
    expect(composeState.sends[0]).toMatchObject({
      composeFont: { family: 'Georgia, serif', size: '16px', color: '#188038' },
    });
  });

  it('sends no style when none is chosen', async () => {
    const { pane } = await openNew();
    await addTo('mathieu@selfhostr.test');
    await subject('Point');
    await userEvent.click(within(pane).getByRole('button', { name: /^Envoyer/ }));
    await waitFor(() => expect(composeState.sends).toHaveLength(1));
    expect(composeState.sends[0]).not.toHaveProperty('composeFont');
  });
});

describe('files', () => {
  it('shows the progress of a file being read, and cancels it', async () => {
    let reader: FileReader | undefined;
    vi.spyOn(FileReader.prototype, 'readAsDataURL').mockImplementation(function (this: FileReader) {
      reader = this;
      this.onprogress?.(
        new ProgressEvent('progress', {
          lengthComputable: true,
          loaded: 40,
          total: 100,
        }) as ProgressEvent<FileReader>,
      );
    });
    vi.spyOn(FileReader.prototype, 'abort').mockImplementation(function (this: FileReader) {
      this.onabort?.(new ProgressEvent('abort') as ProgressEvent<FileReader>);
    });
    const { pane } = await openNew();
    const input = pane.querySelector('input[type="file"]') as HTMLInputElement;
    await userEvent.upload(input, new File(['x'.repeat(100)], 'gros.zip', { type: 'application/zip' }));
    const bar = await within(pane).findByRole('progressbar', { name: 'gros.zip, 40 %' });
    expect(bar.getAttribute('aria-valuenow')).toBe('40');
    expect(reader).toBeDefined();
    // Sending waits for it.
    await addTo('mathieu@selfhostr.test');
    await subject('Archive');
    await userEvent.click(within(pane).getByRole('button', { name: /^Envoyer/ }));
    expect(within(pane).getByRole('alert').textContent).toBe(
      'Attendez la fin de l’ajout des pièces jointes.',
    );
    await userEvent.click(within(pane).getByRole('button', { name: "Annuler l'ajout de gros.zip" }));
    expect(within(pane).queryByRole('progressbar')).toBeNull();
    expect(within(pane).queryByRole('list', { name: 'Pièces jointes' })).toBeNull();
  });

  it('shows a check on a file once read, for a second, then its icon again', async () => {
    const { pane } = await openNew();
    const input = pane.querySelector('input[type="file"]') as HTMLInputElement;
    await userEvent.upload(input, new File(['ok'], 'plan.pdf', { type: 'application/pdf' }));
    const mark = await within(pane).findByRole('img', { name: 'plan.pdf est joint' });
    expect(mark.closest('li')?.querySelector('[data-file-icon]')).not.toBeNull();
    await waitFor(() => expect(within(pane).queryByRole('img', { name: 'plan.pdf est joint' })).toBeNull(), {
      timeout: 2500,
    });
    expect(within(pane).getByRole('list', { name: 'Pièces jointes' }).textContent).toContain('plan.pdf');
  });

  it('keeps a file that could not be read, failed, and reads it again on « Réessayer »', async () => {
    let fail = true;
    vi.spyOn(FileReader.prototype, 'readAsDataURL').mockImplementation(function (this: FileReader) {
      if (fail) {
        this.onerror?.(new ProgressEvent('error') as ProgressEvent<FileReader>);
        return;
      }
      Object.defineProperty(this, 'result', { value: 'data:video/quicktime;base64,eA==' });
      this.onload?.(new ProgressEvent('load') as ProgressEvent<FileReader>);
    });
    const { pane } = await openNew();
    const input = pane.querySelector('input[type="file"]') as HTMLInputElement;
    await userEvent.upload(input, new File(['x'], 'visite.mov', { type: 'video/quicktime' }));
    expect(await within(pane).findByRole('img', { name: "visite.mov n'a pas pu être lu" })).toBeTruthy();
    expect(within(pane).queryByRole('progressbar')).toBeNull();
    fail = false;
    await userEvent.click(within(pane).getByRole('button', { name: "Réessayer d'ajouter visite.mov" }));
    expect(await within(pane).findByRole('img', { name: 'visite.mov est joint' })).toBeTruthy();
    expect(within(pane).queryByRole('button', { name: /^Réessayer/ })).toBeNull();
  });

  it('removes a failed file on its cross', async () => {
    vi.spyOn(FileReader.prototype, 'readAsDataURL').mockImplementation(function (this: FileReader) {
      this.onerror?.(new ProgressEvent('error') as ProgressEvent<FileReader>);
    });
    const { pane } = await openNew();
    const input = pane.querySelector('input[type="file"]') as HTMLInputElement;
    await userEvent.upload(input, new File(['x'], 'scan.png', { type: 'image/png' }));
    await within(pane).findByRole('img', { name: "scan.png n'a pas pu être lu" });
    await userEvent.click(within(pane).getByRole('button', { name: 'Retirer scan.png' }));
    expect(within(pane).queryByRole('list', { name: 'Pièces jointes' })).toBeNull();
  });

  it('refuses a file over what is left of the 25 MB, and says how much is used', async () => {
    const { pane } = await openNew();
    const input = pane.querySelector('input[type="file"]') as HTMLInputElement;
    const big = new File(['x'], 'film.mov', { type: 'video/quicktime' });
    Object.defineProperty(big, 'size', { value: 26 * 1024 * 1024 });
    await userEvent.upload(input, big);
    expect(within(pane).getByRole('alert').textContent).toBe(
      'film.mov est trop lourd : il reste 25 Mo sur les 25 Mo du message.',
    );
    await userEvent.upload(
      input,
      new File([new Uint8Array(96 * 1024)], 'a.pdf', { type: 'application/pdf' }),
    );
    await within(pane).findByRole('list', { name: 'Pièces jointes' });
    expect(within(pane).queryByText(/sur 25 Mo/)).toBeNull();
    const heavy = new File(['x'], 'b.iso', { type: 'application/octet-stream' });
    Object.defineProperty(heavy, 'size', { value: 21 * 1024 * 1024 });
    vi.spyOn(FileReader.prototype, 'readAsDataURL').mockImplementation(function (this: FileReader) {
      Object.defineProperty(this, 'result', { value: 'data:application/octet-stream;base64,eA==' });
      this.onload?.(new ProgressEvent('load') as ProgressEvent<FileReader>);
    });
    await userEvent.upload(input, heavy);
    // Near the limit, the usage is said under the files.
    expect(await within(pane).findByText('21,1 Mo sur 25 Mo')).toBeTruthy();
  });

  it('attaches files dropped on the pane', async () => {
    const { pane } = await openNew();
    const file = new File(['ok'], 'notes.txt', { type: 'text/plain' });
    const dt = transfer([file]);
    fireEvent.dragEnter(pane, { dataTransfer: dt });
    expect(screen.getByText('Déposez les fichiers pour les joindre')).toBeTruthy();
    const drop = createEvent.drop(pane, { dataTransfer: dt });
    fireEvent(pane, drop);
    expect(screen.queryByText('Déposez les fichiers pour les joindre')).toBeNull();
    const list = await within(pane).findByRole('list', { name: 'Pièces jointes' });
    expect(list.textContent).toContain('notes.txt');
  });
});

describe('before sending', () => {
  it('asks about an empty subject, and goes back to the message', async () => {
    const { pane } = await openNew();
    await addTo('mathieu@selfhostr.test');
    await userEvent.click(within(pane).getByRole('button', { name: /^Envoyer/ }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Envoyer quand même ?' });
    expect(dialog.textContent).toContain("Le message n'a pas d'objet.");
    await userEvent.click(within(dialog).getByRole('button', { name: 'Revenir au message' }));
    expect(composeState.sends).toHaveLength(0);
    await userEvent.click(within(pane).getByRole('button', { name: /^Envoyer/ }));
    await userEvent.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Envoyer' }),
    );
    await waitFor(() => expect(composeState.sends).toHaveLength(1));
  });

  it('asks when the text mentions a file that is not there, also for Plus tard', async () => {
    const { pane } = await openNew();
    await addTo('mathieu@selfhostr.test');
    await subject('Devis');
    await userEvent.click(screen.getByRole('textbox', { name: 'Corps du message' }));
    await userEvent.keyboard('Voici le devis ci-joint.');
    await sendLater(pane, 'Demain matin, 8:00');
    const dialog = await screen.findByRole('alertdialog', { name: 'Envoyer quand même ?' });
    expect(dialog.textContent).toContain('aucun fichier n’est joint');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Programmer' }));
    await waitFor(() => expect(composeState.scheduled).toHaveLength(1));
  });
});

describe('drafts', () => {
  it('a draft of the Drafts folder opens in Écrire, with its files, and replaces its copy', async () => {
    await renderApp(`/mail/${selfhostr.id}/Drafts`);
    await userEvent.click(await screen.findByRole('link', { name: /Devis atelier/ }));
    const pane = await formPane();
    expect(within(pane).getByRole('button', { name: 'Retirer Sophie Martin' })).toBeTruthy();
    expect((within(pane).getByRole('textbox', { name: 'Objet' }) as HTMLInputElement).value).toBe(
      'Devis atelier',
    );
    expect(screen.getByRole('textbox', { name: 'Corps du message' }).textContent).toContain(
      "Voici le devis de l'atelier.",
    );
    expect(within(pane).getByRole('list', { name: 'Pièces jointes' }).textContent).toContain('devis.pdf');
    // Its text holds its signature already: none is offered, none will be added.
    expect(within(pane).queryByRole('region', { name: 'Signature' })).toBeNull();

    await userEvent.click(within(pane).getByRole('button', { name: 'Fermer, le brouillon est gardé' }));
    // Nothing changed: nothing saved.
    expect(composeState.drafts).toHaveLength(0);
  });

  it('a reopened draft goes out with its files, deleting the stored copy', async () => {
    await renderApp(`/mail/${selfhostr.id}/Drafts`);
    await userEvent.click(await screen.findByRole('link', { name: /Devis atelier/ }));
    const pane = await formPane();
    await within(pane).findByRole('list', { name: 'Pièces jointes' }, { timeout: 3000 });
    await userEvent.click(within(pane).getByRole('button', { name: /^Envoyer/ }));
    await waitFor(() => expect(composeState.sends).toHaveLength(1));
    const sent = composeState.sends[0] as Sent;
    expect(sent.to).toEqual(['Sophie Martin <sophie.martin@perso.test>']);
    expect(sent.attachments).toEqual([
      expect.objectContaining({ filename: 'devis.pdf', content: btoa('part 2') }),
    ]);
    expect(sent.editedSignature).toBe('');
    expect(sent.draft).toEqual({ uid: 8801, folder: 'Drafts', accountId: selfhostr.id });
  });
});

describe('entries', () => {
  it('a mailto link in the app opens Écrire with its fields', async () => {
    await renderApp('/mail');
    const link = document.createElement('a');
    link.href = 'mailto:info@atelier.test?subject=Horaires&body=Bonjour%2C%0Aquels%20horaires%20%3F';
    link.textContent = 'écrire';
    document.body.append(link);
    await userEvent.click(link);
    const pane = await formPane();
    expect(within(pane).getByRole('button', { name: 'Retirer info@atelier.test' })).toBeTruthy();
    expect((within(pane).getByRole('textbox', { name: 'Objet' }) as HTMLInputElement).value).toBe('Horaires');
    expect(screen.getByRole('textbox', { name: 'Corps du message' }).textContent).toBe(
      'Bonjour,quels horaires ?',
    );
    link.remove();
  });

  it('?mailto= in the address opens Écrire', async () => {
    await renderApp(`/mail?mailto=${encodeURIComponent('mailto:a@atelier.test?cc=b@atelier.test')}`);
    const pane = await formPane();
    expect(within(pane).getByRole('button', { name: 'Retirer a@atelier.test' })).toBeTruthy();
    expect(within(pane).getByRole('combobox', { name: 'Cc' })).toBeTruthy();
  });

  it('r, a and f reply, reply to all and forward the open message; g then a still goes to the agenda', async () => {
    const { router } = await renderApp(`/mail?m=${fx.id(7001)}`);
    await screen.findByRole('region', { name: 'Lecture' });
    fireEvent.keyDown(document.body, { key: 'f' });
    const forward = await formPane('Transfert');
    expect(within(forward).getByRole('textbox', { name: 'Objet' })).toHaveProperty(
      'value',
      'Fwd: Re: shadow run G3',
    );
    act(() => useCompose.getState().closeCompose(currentSession()?.key ?? -1));
    fireEvent.keyDown(document.body, { key: 'r' });
    const reply = await formPane('Réponse');
    expect(within(reply).getByRole('button', { name: 'Retirer Mathieu' })).toBeTruthy();
    act(() => useCompose.getState().closeCompose(currentSession()?.key ?? -1));
    fireEvent.keyDown(document.body, { key: 'g' });
    fireEvent.keyDown(document.body, { key: 'a' });
    await waitFor(() => expect(router.state.location.pathname).toBe('/calendar'));
    expect(currentSession()).toBeNull();
  });

  it('the palette offers Écrire, no longer « Bientôt »', async () => {
    const { buildCommands } = await import('../../palette/commands.ts');
    expect(buildCommands([], () => undefined).find((c) => c.id === 'compose')?.soon).toBeUndefined();
  });

  it('the palette command opens Écrire', async () => {
    await renderApp('/mail');
    act(() => emitCommand('compose'));
    expect(await screen.findByRole('region', { name: 'Nouveau message' })).toBeTruthy();
  });
});
