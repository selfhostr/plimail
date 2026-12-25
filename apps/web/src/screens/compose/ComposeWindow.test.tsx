import { route } from '@plimail/client';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { composeState, resetComposeMock } from '../../mocks/compose.ts';
import * as fx from '../../mocks/fixtures.ts';
import { server } from '../../mocks/server.ts';
import { currentFrom, findFromPicker } from '../../test/fromPicker.ts';
import { renderApp } from '../../test/renderApp.tsx';
import { AUTOSAVE_MS } from './ComposePane.tsx';
import { forgetPlacement } from './ComposeWindow.tsx';
import { currentSession, useCompose } from './store.ts';

// The picker is emoji-mart in a shadow root; its own list is not what is tested here.
vi.mock('../../emoji/EmojiPicker.tsx', () => ({
  default: ({ onPick }: { onPick: (emoji: string) => void }) => (
    <button type="button" onClick={() => onPick('🎉')}>
      choisir 🎉
    </button>
  ),
}));

beforeAll(async () => {
  await import('./ComposeWindow.tsx');
  await import('../../emoji/EmojiPicker.tsx');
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
  resetComposeMock();
  localStorage.clear();
  forgetPlacement();
  useCompose.setState({ sessions: [], toast: null });
});
afterEach(() => {
  vi.restoreAllMocks();
  useCompose.setState({ sessions: [], toast: null });
});

async function openWindow(path = '/mail') {
  await renderApp(path);
  await userEvent.click(screen.getByRole('button', { name: 'Écrire' }));
  const win = await screen.findByRole('dialog', { name: "Fenêtre d'écriture" }, { timeout: 5000 });
  await findFromPicker(win, 5000);
  return win;
}

const windows = () => screen.queryAllByRole('dialog', { name: "Fenêtre d'écriture" });
const headerOf = (win: HTMLElement) => win.querySelector('header') as HTMLElement;
type SavedDraft = { subject: string; existingUid?: number };

describe('the floating window', () => {
  it('opens over the page: the reading pane stays', async () => {
    const win = await openWindow();
    expect(screen.getByRole('region', { name: 'Lecture' })).toBeTruthy();
    expect(win.contains(screen.getByRole('region', { name: 'Lecture' }))).toBe(false);
    expect(within(win).getByRole('region', { name: 'Nouveau message' })).toBeTruthy();
  });

  it('folds to its bar and opens again; the draft is kept', async () => {
    const win = await openWindow();
    await userEvent.type(within(win).getByRole('textbox', { name: 'Objet' }), 'Devis');
    await userEvent.click(within(win).getByRole('button', { name: 'Réduire' }));
    expect(win.getAttribute('data-minimized')).toBe('true');
    await userEvent.click(within(win).getByRole('button', { name: 'Rouvrir' }));
    expect(win.getAttribute('data-minimized')).toBe('false');
    expect(within(win).getByRole('textbox', { name: 'Objet' })).toHaveProperty('value', 'Devis');
  });

  it('is enlarged and brought back', async () => {
    const win = await openWindow();
    await userEvent.click(within(win).getByRole('button', { name: 'Agrandir' }));
    expect(win.getAttribute('data-maximized')).toBe('true');
    await userEvent.click(within(win).getByRole('button', { name: 'Réduire la taille' }));
    expect(win.getAttribute('data-maximized')).toBe('false');
  });

  it('is dragged by its header', async () => {
    const win = await openWindow();
    win.getBoundingClientRect = () => new DOMRect(400, 300, 600, 500);
    const header = within(win).getByRole('heading', { name: 'Nouveau message' }).parentElement as HTMLElement;
    header.setPointerCapture = () => {};
    fireEvent.pointerDown(header, { button: 0, clientX: 450, clientY: 320, pointerId: 1 });
    fireEvent.pointerMove(header, { clientX: 350, clientY: 270, pointerId: 1 });
    fireEvent.pointerUp(header, { pointerId: 1 });
    expect(win.style.left).toBe('300px');
    expect(win.style.top).toBe('250px');
  });

  it('Échap closes it, the draft kept', async () => {
    const win = await openWindow();
    await userEvent.click(within(win).getByRole('textbox', { name: 'Objet' }));
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(currentSession()).toBeNull());
    expect(screen.queryByRole('dialog', { name: "Fenêtre d'écriture" })).toBeNull();
  });

  it('« Ouvrir dans une nouvelle fenêtre » opens /compose and hands the draft over', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue({} as Window);
    const win = await openWindow();
    await userEvent.type(within(win).getByRole('textbox', { name: 'Objet' }), 'Devis');
    // Just the icon: no menu in between.
    expect(within(win).queryByRole('button', { name: 'Plus d’options' })).toBeNull();
    await userEvent.click(within(win).getByRole('button', { name: 'Ouvrir dans une nouvelle fenêtre' }));
    expect(open).toHaveBeenCalledTimes(1);
    const url = String(open.mock.calls[0]?.[0]);
    expect(url).toMatch(/^\/compose\?k=/);
    // The new window asks for the draft; this one saves it, then lets go.
    const key = new URL(url, 'http://x').searchParams.get('k') ?? '';
    const draft = await act(() => window.__plimailCompose?.(key));
    expect(draft?.subject).toBe('Devis');
    expect(currentSession()).toBeNull();
    expect(await window.__plimailCompose?.(key)).toBeNull();
  });

  it('has small window controls side by side, enlarge drawn as arrows, and no assistant in its header', async () => {
    const win = await openWindow();
    const header = headerOf(win);
    const names = within(header)
      .getAllByRole('button')
      .map((b) => b.getAttribute('aria-label'));
    expect(names).toEqual([
      'Ouvrir dans une nouvelle fenêtre',
      'Réduire',
      'Agrandir',
      'Fermer, le brouillon est gardé',
    ]);
    const group = within(header).getByRole('button', { name: 'Agrandir' }).parentElement as HTMLElement;
    expect(within(group).getAllByRole('button')).toHaveLength(4);
    // no square: the two arrows of « Agrandir », then the two of « Réduire la taille »
    expect(within(header).getByRole('button', { name: 'Agrandir' }).querySelector('rect')).toBeNull();
    await userEvent.click(within(header).getByRole('button', { name: 'Agrandir' }));
    expect(
      within(header).getByRole('button', { name: 'Réduire la taille' }).querySelector('rect'),
    ).toBeNull();
    // The assistant has its place at the bottom left of the footer.
    const footer = win.querySelector('footer') as HTMLElement;
    expect(within(header).queryByRole('button', { name: /Assistant/ })).toBeNull();
    const first = footer.firstElementChild as HTMLElement;
    expect(first.querySelector('[aria-label="Envoyer"]')).toBeNull();
  });
});

describe('the sender of a new message', () => {
  it('is the mailbox it is written from, before the default sender', async () => {
    const gmail = fx.accounts[2];
    const win = await openWindow(`/mail/${gmail?.id}/INBOX`);
    expect(await currentFrom(win)).toBe(`${gmail?.name} · ${gmail?.email_address}`);
  });

  it('is the default sender in the unified inbox', async () => {
    const selfhostr = fx.accounts[1];
    const win = await openWindow('/mail');
    expect(await currentFrom(win)).toBe(`${selfhostr?.name} · ${selfhostr?.email_address}`);
  });
});

/** The row of windows given `room` pixels (jsdom lays nothing out: the row's own bound is read from its style). */
function rowOf(room: number) {
  const real = window.getComputedStyle.bind(window);
  vi.spyOn(window, 'getComputedStyle').mockImplementation((el, pseudo) =>
    el instanceof HTMLElement && el.querySelector(':scope > [data-compose-window]')
      ? ({ maxWidth: `${room}px`, columnGap: '8px' } as CSSStyleDeclaration)
      : real(el, pseudo),
  );
}

describe('several messages at once', () => {
  it('opens a second window open beside the first, each with its own draft', async () => {
    const first = await openWindow();
    await userEvent.type(within(first).getByRole('textbox', { name: 'Objet' }), 'Devis');
    await userEvent.click(screen.getByRole('button', { name: 'Écrire' }));
    await waitFor(() => expect(windows()).toHaveLength(2));
    const second = windows()[1] as HTMLElement;
    await findFromPicker(second, 5000);
    // Both open, the new one nearest the corner (last in the row).
    expect(first.getAttribute('data-minimized')).toBe('false');
    expect(second.getAttribute('data-minimized')).toBe('false');
    expect(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // Two regions, two names.
    expect(within(first).getByRole('region', { name: 'Nouveau message' })).toBeTruthy();
    expect(within(second).getByRole('region', { name: 'Nouveau message (2)' })).toBeTruthy();
    await userEvent.type(within(second).getByRole('textbox', { name: 'Objet' }), 'Facture');

    // Each saves its own copy.
    await waitFor(() => expect(composeState.drafts).toHaveLength(2), { timeout: AUTOSAVE_MS + 5000 });
    const saved = composeState.drafts as SavedDraft[];
    expect(saved.map((d) => d.subject).sort()).toEqual(['Devis', 'Facture']);
    expect(saved.every((d) => d.existingUid === undefined)).toBe(true);

    // Folded, it is told apart by its subject; open again, it is as it was, and the second stays open.
    await userEvent.click(within(first).getByRole('button', { name: 'Réduire' }));
    expect(first.getAttribute('data-minimized')).toBe('true');
    expect(within(headerOf(first)).getByRole('heading').textContent).toBe('Devis');
    await userEvent.click(within(first).getByRole('button', { name: 'Rouvrir' }));
    expect(first.getAttribute('data-minimized')).toBe('false');
    expect(second.getAttribute('data-minimized')).toBe('false');
    const subject = within(first).getByRole('textbox', { name: 'Objet' });
    expect(subject).toHaveProperty('value', 'Devis');
    await userEvent.type(subject, ' 2027');
    await waitFor(() => expect(composeState.drafts).toHaveLength(3), { timeout: AUTOSAVE_MS + 5000 });
    // The next save of the first replaces its own copy (the mock gives uids from 900 in order), not the second's.
    const devis = (composeState.drafts as SavedDraft[]).findIndex((d) => d.subject === 'Devis');
    const again = composeState.drafts[2] as SavedDraft;
    expect(again.subject).toBe('Devis 2027');
    expect(again.existingUid).toBe(900 + devis);

    // Closing one leaves the other.
    await userEvent.click(within(first).getByRole('button', { name: /^Fermer/ }));
    await waitFor(() => expect(windows()).toHaveLength(1));
    expect(within(windows()[0] as HTMLElement).getByRole('textbox', { name: 'Objet' })).toHaveProperty(
      'value',
      'Facture',
    );
  }, 30_000);

  it('folds the older window to its bar when the row has no room for both, and a press on the bar opens it', async () => {
    const first = await openWindow();
    // Two windows of 620 px and their gap need 1248 px.
    rowOf(1000);
    await userEvent.click(screen.getByRole('button', { name: 'Écrire' }));
    await waitFor(() => expect(windows()).toHaveLength(2));
    const second = windows()[1] as HTMLElement;
    expect(first.getAttribute('data-minimized')).toBe('true');
    expect(second.getAttribute('data-minimized')).toBe('false');
    // Opened again from its bar, it is in front; the other folds in its turn.
    await userEvent.click(within(headerOf(first)).getByRole('heading'));
    expect(first.getAttribute('data-minimized')).toBe('false');
    expect(second.getAttribute('data-minimized')).toBe('true');
    expect(currentSession()?.key).toBe(Number(first.dataset.composeKey));
  });

  it('keeps both open when the row has room for both', async () => {
    const first = await openWindow();
    rowOf(1300);
    await userEvent.click(screen.getByRole('button', { name: 'Écrire' }));
    await waitFor(() => expect(windows()).toHaveLength(2));
    expect(first.getAttribute('data-minimized')).toBe('false');
    expect((windows()[1] as HTMLElement).getAttribute('data-minimized')).toBe('false');
  });
});

describe('the size of the window', () => {
  function pull(win: HTMLElement, edge: string, dx: number, dy: number) {
    const grip = win.querySelector(`[data-edge="${edge}"]`) as HTMLElement;
    grip.setPointerCapture = () => {};
    fireEvent.pointerDown(grip, { button: 0, clientX: 0, clientY: 0, pointerId: 1 });
    fireEvent.pointerMove(grip, { clientX: dx, clientY: dy, pointerId: 1 });
    fireEvent.pointerUp(grip, { pointerId: 1 });
  }

  it('is changed by its corner and its edges, within bounds, and kept for the next window', async () => {
    const win = await openWindow();
    win.getBoundingClientRect = () => new DOMRect(400, 100, 620, 700);
    // The edges draw nothing: a grip in a corner read as a broken corner.
    expect(win.querySelector('[data-grip]')).toBeNull();
    pull(win, 'nw', -100, -50);
    expect(win.style.getPropertyValue('--compose-w')).toBe('720px');
    expect(win.style.getPropertyValue('--compose-h')).toBe('750px');
    // It stays in its corner: grown from its free sides.
    expect(win.style.left).toBe('');
    pull(win, 'w', 900, 0);
    expect(win.style.getPropertyValue('--compose-w')).toBe('420px');
    expect(JSON.parse(localStorage.getItem('plimail.compose.size') ?? 'null')).toEqual({
      width: 420,
      height: 700,
    });

    await userEvent.click(within(win).getByRole('button', { name: /^Fermer/ }));
    await waitFor(() => expect(windows()).toHaveLength(0));
    await userEvent.click(screen.getByRole('button', { name: 'Écrire' }));
    const next = await screen.findByRole('dialog', { name: "Fenêtre d'écriture" });
    expect(next.style.getPropertyValue('--compose-w')).toBe('420px');
    expect(next.style.getPropertyValue('--compose-h')).toBe('700px');
  });

  it('has no edges folded or enlarged', async () => {
    const win = await openWindow();
    expect(win.querySelectorAll('[data-edge]')).toHaveLength(8);
    await userEvent.click(within(win).getByRole('button', { name: 'Agrandir' }));
    expect(win.querySelectorAll('[data-edge]')).toHaveLength(0);
    await userEvent.click(within(win).getByRole('button', { name: 'Réduire la taille' }));
    await userEvent.click(within(win).getByRole('button', { name: 'Réduire' }));
    expect(win.querySelectorAll('[data-edge]')).toHaveLength(0);
  });
});

describe('the foot', () => {
  it('is one line: the bin, Aa, files, emoji and IA at the left; « … » then Envoyer at the right', async () => {
    const win = await openWindow();
    const footer = win.querySelector('footer') as HTMLElement;
    const names = within(footer)
      .getAllByRole('button')
      .map((b) => b.getAttribute('aria-label') ?? b.textContent);
    expect(names).toEqual([
      'Supprimer le brouillon',
      'Barre de mise en forme',
      'Joindre un fichier',
      'Emoji',
      'Assistant IA',
      'Options du message',
      'Envoyer',
      'Autres façons d’envoyer',
    ]);
    // The lock is in « … », not in the foot.
    expect(within(footer).queryByRole('button', { name: 'Chiffrer avec PGP' })).toBeNull();
  });
});

const frame = () => act(() => new Promise<void>((done) => requestAnimationFrame(() => done())));

describe('the formatting bar', () => {
  it('sits above the foot in one pill: undo | font | size | B I U colour | lists, alignment | « … »', async () => {
    const win = await openWindow();
    const bar = within(win).getByRole('toolbar', { name: 'Mise en forme' });
    const footer = win.querySelector('footer') as HTMLElement;
    const body = win.querySelector('form [class*="body"]') as HTMLElement;
    expect(body.compareDocumentPosition(bar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(bar.compareDocumentPosition(footer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(
      within(bar)
        .getAllByRole('button')
        .map((x) => x.getAttribute('aria-label')),
    ).toEqual([
      'Annuler la modification',
      'Rétablir la modification',
      'Police par défaut',
      'Taille du texte',
      'Gras',
      'Italique',
      'Souligné',
      'Couleur du texte',
      'Liste numérotée',
      'Liste à puces',
      'Alignement',
      'Plus de mise en forme',
    ]);
    expect(within(bar).getAllByRole('separator')).toHaveLength(4);
    // The emoji and the paper clip are in the foot, not in the bar nor in the header.
    expect(within(bar).queryByRole('button', { name: 'Joindre un fichier' })).toBeNull();
    expect(within(bar).queryByRole('button', { name: 'Emoji' })).toBeNull();
    expect(within(headerOf(win)).queryByRole('button', { name: 'Joindre un fichier' })).toBeNull();
    // Nothing to undo yet.
    expect(
      within(bar).getByRole('button', { name: 'Annuler la modification' }).hasAttribute('disabled'),
    ).toBe(true);
  });

  it('is shown and hidden by « Aa » of the foot, and the choice is kept', async () => {
    const win = await openWindow();
    const aa = within(win).getByRole('button', { name: 'Barre de mise en forme' });
    expect(aa.getAttribute('aria-pressed')).toBe('true');
    await userEvent.click(aa);
    expect(within(win).queryByRole('toolbar', { name: 'Mise en forme' })).toBeNull();
    expect(aa.getAttribute('aria-pressed')).toBe('false');
    // The shortcuts still work without it.
    const editor = within(win).getByRole('textbox', { name: 'Corps du message' });
    await userEvent.click(editor);
    await userEvent.keyboard('{Control>}b{/Control}gras');
    expect(editor.innerHTML).toContain('<strong>gras</strong>');
    // Kept for the next window.
    await userEvent.click(within(win).getByRole('button', { name: /^Fermer/ }));
    await waitFor(() => expect(windows()).toHaveLength(0));
    await userEvent.click(screen.getByRole('button', { name: 'Écrire' }));
    const next = await screen.findByRole('dialog', { name: "Fenêtre d'écriture" });
    await findFromPicker(next, 5000);
    expect(within(next).queryByRole('toolbar', { name: 'Mise en forme' })).toBeNull();
    await userEvent.click(within(next).getByRole('button', { name: 'Barre de mise en forme' }));
    expect(within(next).getByRole('toolbar', { name: 'Mise en forme' })).toBeTruthy();
  });

  it('says the name and the shortcut of a button', async () => {
    const win = await openWindow();
    const bar = within(win).getByRole('toolbar', { name: 'Mise en forme' });
    await userEvent.hover(within(bar).getByRole('button', { name: 'Gras' }));
    const tip = await screen.findByRole('tooltip', {}, { timeout: 3000 });
    expect(tip.textContent).toBe('GrasCtrl+B');
  });

  it('sets the font, the size and the alignment of the text, from their menus', async () => {
    const win = await openWindow();
    const editor = within(win).getByRole('textbox', { name: 'Corps du message' });
    const bar = within(win).getByRole('toolbar', { name: 'Mise en forme' });
    // On a selection: a click back in the text would drop marks set for the next characters.
    await userEvent.click(editor);
    await userEvent.keyboard('Bonjour{Control>}a{/Control}');
    await userEvent.click(within(bar).getByRole('button', { name: /^Police/ }));
    await userEvent.click(await screen.findByRole('menuitemradio', { name: 'Georgia' }));
    await frame();
    await userEvent.click(within(bar).getByRole('button', { name: 'Taille du texte' }));
    await userEvent.click(await screen.findByRole('menuitemradio', { name: 'Grand' }));
    await frame();
    expect(editor.innerHTML).toMatch(/font-family: Georgia, serif/);
    expect(editor.innerHTML).toMatch(/font-size: 18px/);
    expect(within(bar).getByRole('button', { name: /^Police/ }).textContent).toBe('Georgia');
    await userEvent.click(within(bar).getByRole('button', { name: 'Alignement' }));
    await userEvent.click(await screen.findByRole('menuitemradio', { name: /^Centrer/ }));
    await frame();
    expect(editor.querySelector('p')?.getAttribute('style')).toMatch(/^text-align: center;?$/);
  });

  it('keeps the indent and the rest in « … », and indents a paragraph and takes it back from there', async () => {
    const win = await openWindow();
    const editor = within(win).getByRole('textbox', { name: 'Corps du message' });
    const bar = within(win).getByRole('toolbar', { name: 'Mise en forme' });
    await userEvent.click(editor);
    await userEvent.keyboard('Texte');
    // After an item the menu gives its button the focus and the text takes it back one frame later (Formatting.tsx):
    // a click on « … » made before that is taken by the text's focus, which closes the menu it has just opened.
    const textHasFocus = () => waitFor(() => expect(document.activeElement).toBe(editor));
    const fromMore = async (name: RegExp) => {
      await userEvent.click(within(bar).getByRole('button', { name: 'Plus de mise en forme' }));
      await userEvent.click(await screen.findByRole('menuitem', { name }));
      await frame();
      await textHasFocus();
    };
    await fromMore(/^Augmenter le retrait/);
    await fromMore(/^Augmenter le retrait/);
    expect(editor.querySelector('p')?.getAttribute('style')).toMatch(/^margin-left: 80px;?$/);
    await fromMore(/^Diminuer le retrait/);
    expect(editor.querySelector('p')?.getAttribute('style')).toMatch(/^margin-left: 40px;?$/);

    await userEvent.click(within(bar).getByRole('button', { name: 'Plus de mise en forme' }));
    const more = await screen.findByRole('menu', { name: 'Plus de mise en forme' });
    // Everything fits in the bar (nothing is laid out here): « … » holds only the rest.
    expect(
      within(more)
        .getAllByRole('menuitem')
        .map((i) => i.getAttribute('aria-label') ?? i.textContent),
    ).toEqual([
      'Diminuer le retraitCtrl+[',
      'Augmenter le retraitCtrl+]',
      'BarréCtrl+Maj+S',
      'CitationCtrl+Maj+B',
      'Lien',
      'Effacer la mise en formeCtrl+\\',
    ]);
    await userEvent.click(within(more).getByRole('menuitem', { name: /^Barré/ }));
    await frame();
    await textHasFocus();
    await userEvent.keyboard(' barré');
    expect(editor.innerHTML).toContain('<s> barré</s>');
    // « Effacer la mise en forme » takes the indent and the marks away.
    await userEvent.keyboard('{Control>}a{/Control}');
    await userEvent.click(within(bar).getByRole('button', { name: 'Plus de mise en forme' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: /^Effacer la mise en forme/ }));
    await frame();
    await textHasFocus();
    expect(editor.innerHTML).not.toContain('<s>');
    expect(editor.querySelector('p')?.getAttribute('style')).toBeNull();
  });

  it('undoes and redoes the last change', async () => {
    const win = await openWindow();
    const editor = within(win).getByRole('textbox', { name: 'Corps du message' });
    const bar = within(win).getByRole('toolbar', { name: 'Mise en forme' });
    await userEvent.click(editor);
    await userEvent.keyboard('abc');
    await userEvent.click(within(bar).getByRole('button', { name: 'Annuler la modification' }));
    expect(editor.textContent).toBe('');
    await userEvent.click(within(bar).getByRole('button', { name: 'Rétablir la modification' }));
    expect(editor.textContent).toBe('abc');
  });

  it('underlines, colours and inserts an emoji into the HTML that leaves', async () => {
    const win = await openWindow();
    const editor = within(win).getByRole('textbox', { name: 'Corps du message' });
    await userEvent.click(editor);
    await userEvent.click(within(win).getByRole('button', { name: 'Souligné' }));
    // Tiptap's focus() moves the selection on the next animation frame: typing before it lands loses letters.
    await frame();
    await waitFor(() =>
      expect(within(win).getByRole('button', { name: 'Souligné' }).getAttribute('aria-pressed')).toBe('true'),
    );
    await userEvent.keyboard('sous');
    await userEvent.click(within(win).getByRole('button', { name: 'Souligné' }));
    await frame();
    await userEvent.click(within(win).getByRole('button', { name: 'Emoji' }));
    await userEvent.click(await screen.findByRole('button', { name: 'choisir 🎉' }, { timeout: 5000 }));
    await frame();
    expect(editor.innerHTML).toContain('<u>sous</u>');
    expect(editor.textContent).toContain('🎉');
    await userEvent.click(within(win).getByRole('button', { name: 'Couleur du texte' }));
    await userEvent.click(await screen.findByRole('button', { name: '#d93025' }));
    await frame();
    await userEvent.keyboard('rouge');
    expect(editor.innerHTML).toMatch(/<span style="color: ?(#d93025|rgb\(217, 48, 37\))[^"]*">rouge<\/span>/);
  });
});
