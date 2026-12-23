// The decorations of the Messagerie: drawn around the photo of the members, the picker in the profile menu (what is
// open, what is locked and when, a click wears it at once), the card and the large photo of an author, and the notice
// of a new one, told once.
import { act, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import '../../../mocks/chatDecorations.ts';
import { chatProfileReady } from '../../../test/chatProfile.ts';
import { renderApp } from '../../../test/renderApp.tsx';
import { lockLine } from './DecorationPicker.tsx';

type Deco = { days(n: number, counted?: boolean): void; mythic(on: boolean): void };
const mock = () => (window as unknown as { __mockDeco: Deco }).__mockDeco;

async function openPicker() {
  const user = userEvent.setup();
  await renderApp('/chat');
  await chatProfileReady();
  await user.click(await screen.findByRole('button', { name: /^Noé ?Profil et réglages$/ }));
  const menu = await screen.findByRole('dialog', { name: /Profil et réglages/ });
  await user.click(within(menu).getByRole('menuitem', { name: /Décoration/ }));
  const grid = await screen.findByRole('radiogroup', { name: 'Décoration' });
  return { user, grid };
}

describe('the decorations around a photo', () => {
  it('draws what a member wears around their photo in the lists, and nothing for the others', async () => {
    await renderApp('/chat');
    const people = await screen.findByRole('list', { name: 'Personnes' });
    const theo = await within(people).findByRole('link', { name: /Théo/ });
    await waitFor(() => expect(theo.querySelector('img[data-decoration="foudre"]')).toBeTruthy());
    expect(
      within(people)
        .getByRole('link', { name: /Claire/ })
        .querySelector('img[data-decoration="samourai"]'),
    ).toBeTruthy();
    expect(
      within(people).getByRole('link', { name: /Léa/ }).querySelector('img[data-decoration]'),
    ).toBeNull();
    // Decoration only: never catches a click, never read out.
    const img = theo.querySelector('img[data-decoration]') as HTMLImageElement;
    expect(img.getAttribute('alt')).toBe('');
    expect(img.getAttribute('aria-hidden')).toBe('true');
    expect(img.getAttribute('src')).toMatch(/^\/api\/chat\/decorations\/images\/foudre-small\.webp\?v=/);
  });

  it('is told once for a new one, with a button to wear it', async () => {
    mock().days(0, false);
    const user = userEvent.setup();
    await renderApp('/chat');
    const notice = await screen.findByText('Nouvelle décoration : Diamant', undefined, { timeout: 15_000 });
    expect(notice).toBeTruthy();
    // Acknowledged as soon as it is shown: the next visit says nothing.
    await waitFor(async () => {
      const state = await (await fetch('/api/chat/decorations')).json();
      expect(state.fresh).toBeNull();
    });
    await user.click(screen.getByRole('button', { name: 'Porter' }));
    await waitFor(async () => {
      const state = await (await fetch('/api/chat/decorations')).json();
      expect(state.worn).toBe('diamant');
    });
  });

  it('shows nothing and offers nothing on a server with no decoration', async () => {
    localStorage.setItem('plimail.mock.decorationsOff', '1');
    try {
      const user = userEvent.setup();
      await renderApp('/chat');
      await chatProfileReady();
      const people = await screen.findByRole('list', { name: 'Personnes' });
      await within(people).findByRole('link', { name: /Théo/ });
      expect(document.querySelector('img[data-decoration]')).toBeNull();
      await user.click(await screen.findByRole('button', { name: /^Noé ?Profil et réglages$/ }));
      const menu = await screen.findByRole('dialog', { name: /Profil et réglages/ });
      expect(within(menu).queryByRole('menuitem', { name: /Décoration/ })).toBeNull();
    } finally {
      localStorage.removeItem('plimail.mock.decorationsOff');
    }
  });

  it('says nothing when there is nothing new', async () => {
    await renderApp('/chat');
    await chatProfileReady();
    expect(screen.queryByText(/Nouvelle décoration/)).toBeNull();
  });
});

describe('the picker', () => {
  it('shows the fifteen and « none », the locked ones greyed with when they open', async () => {
    const { grid } = await openPicker();
    const cells = within(grid).getAllByRole('radio');
    expect(cells).toHaveLength(15);
    const cell = (name: string) => cells.find((c) => c.textContent?.startsWith(name)) as HTMLElement;
    // Open: the five, and one day of use (Diamant).
    for (const name of ['Cuivre', 'Argent', 'Or', 'Émeraude', 'Améthyste', 'Diamant'])
      expect(cell(name).getAttribute('aria-disabled'), name).toBe('false');
    expect(cell('Océan').getAttribute('aria-disabled')).toBe('true');
    expect(cell('Océan').textContent).toMatch(/Demain/);
    expect(cell('Foudre').textContent).toMatch(/Dans 2 jours/);
    expect(cell('Cosmos').textContent).toMatch(/Dans 8 jours/);
    expect(cell('Mythique').getAttribute('aria-disabled')).toBe('true');
    expect(cell('Mythique').textContent).toMatch(/Réservée aux contributeurs/);
    // Their own photo in each one, the frame behind it.
    expect(cells.every((c) => c.querySelector('img[src^="/api/chat/decorations/images/"]'))).toBe(true);
    expect(screen.getByRole('button', { name: 'Aucune' })).toBeTruthy();
  });

  it('wears one at once, refuses a locked one, and takes it off with « none »', async () => {
    const { user, grid } = await openPicker();
    const cells = () => within(grid).getAllByRole('radio');
    const cell = (name: string) => cells().find((c) => c.textContent?.startsWith(name)) as HTMLElement;
    await user.click(cell('Or'));
    await waitFor(() => expect(cell('Or').getAttribute('aria-checked')).toBe('true'));
    expect(cell('Or').textContent).toMatch(/Portée/);
    // The server says what the others see: the member list carries it.
    const members = await (await fetch('/api/chat/members')).json();
    expect(members.members.filter((m: { decoration: string | null }) => m.decoration === 'or')).toHaveLength(
      1,
    );
    await user.click(cell('Océan'));
    expect(cell('Océan').getAttribute('aria-checked')).toBe('false');
    expect(cell('Or').getAttribute('aria-checked')).toBe('true');
    await user.click(screen.getByRole('button', { name: 'Aucune' }));
    await waitFor(() => expect(cell('Or').getAttribute('aria-checked')).toBe('false'));
  });

  it('opens Mythique only for the contributors flag', async () => {
    mock().mythic(true);
    const { grid } = await openPicker();
    const mythic = within(grid)
      .getAllByRole('radio')
      .find((c) => c.textContent?.startsWith('Mythique')) as HTMLElement;
    expect(mythic.getAttribute('aria-disabled')).toBe('false');
    expect(mythic.textContent).not.toMatch(/Réservée/);
  });

  it('says when a locked one opens', () => {
    expect(lockLine({ id: 'ocean', state: 'locked', inDays: 1 })).toBe('Demain');
    expect(lockLine({ id: 'cosmos', state: 'locked', inDays: 5 })).toBe('Dans 5 jours');
    expect(lockLine({ id: 'mythique', state: 'reserved', inDays: null })).toBe('Réservée aux contributeurs');
    expect(lockLine({ id: 'or', state: 'unlocked', inDays: null })).toBeNull();
  });
});

describe('the card of an author', () => {
  it('opens from the photo with their decoration, and the photo opens very large until Escape', async () => {
    const user = userEvent.setup();
    await renderApp('/chat');
    await screen.findByRole('heading', { level: 1, name: /support|général/ });
    const open = (await screen.findAllByRole('button', { name: 'Profil de Théo Rossier' }))[0] as HTMLElement;
    await user.click(open);
    const card = await screen.findByRole('dialog', { name: 'Théo Rossier' });
    expect(card.querySelector('img[data-decoration="foudre"]')).toBeTruthy();
    // The card draws the large picture, not the small one.
    expect(card.querySelector('img[data-decoration]')?.getAttribute('src')).not.toMatch(/-128/);
    await user.click(within(card).getByRole('button', { name: 'Photo de Théo Rossier' }));
    const large = await screen.findByRole('dialog', { name: 'Photo de Théo Rossier' });
    expect(large.querySelector('img[data-decoration="foudre"]')).toBeTruthy();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Photo de Théo Rossier' })).toBeNull());
    act(() => {});
  });
});
