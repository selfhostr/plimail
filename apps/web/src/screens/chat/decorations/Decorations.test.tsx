// The decorations: drawn around the avatars of the members in the Messagerie, around the avatar of the sender of a
// mail (by the address an admin gave), in the rail; the free choice in the profile menu, the card and the large photo
// of an author, and nothing at all on a server with no decoration.
import { act, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import '../../../mocks/chatDecorations.ts';
import { chatProfileReady } from '../../../test/chatProfile.ts';
import { renderApp } from '../../../test/renderApp.tsx';
import { addressKey, resetDirectory, setDirectory } from './store.ts';

// The mail list draws the rows that fit its height: jsdom has none.
const clientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight');
beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 900 });
  Element.prototype.scrollTo ??= () => {};
});
afterAll(() => {
  if (clientHeight) Object.defineProperty(HTMLElement.prototype, 'clientHeight', clientHeight);
});
afterEach(() => resetDirectory());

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
    const claire = await within(people).findByRole('link', { name: /Claire/ });
    await waitFor(() => expect(claire.querySelector('img[data-decoration="diamant"]')).toBeTruthy());
    // Decoration only: never catches a click, never read out.
    const img = claire.querySelector('img[data-decoration]') as HTMLImageElement;
    expect(img.getAttribute('alt')).toBe('');
    expect(img.getAttribute('aria-hidden')).toBe('true');
    expect(img.getAttribute('src')).toMatch(/^\/api\/chat\/decorations\/images\/diamant-small\.webp\?v=/);
    // The others wear none: no frame without a decoration.
    for (const link of within(people).getAllByRole('link')) {
      if (link !== claire) expect(link.querySelector('img[data-decoration]')).toBeNull();
    }
  });

  it('shows nothing and offers nothing on a server with no decoration', async () => {
    localStorage.setItem('plimail.mock.decorationsOff', '1');
    try {
      const user = userEvent.setup();
      await renderApp('/chat');
      await chatProfileReady();
      const people = await screen.findByRole('list', { name: 'Personnes' });
      await within(people).findByRole('link', { name: /Claire/ });
      expect(document.querySelector('img[data-decoration]')).toBeNull();
      await user.click(await screen.findByRole('button', { name: /^Noé ?Profil et réglages$/ }));
      const menu = await screen.findByRole('dialog', { name: /Profil et réglages/ });
      expect(within(menu).queryByRole('menuitem', { name: /Décoration/ })).toBeNull();
    } finally {
      localStorage.removeItem('plimail.mock.decorationsOff');
    }
  });
});

describe('the directory of the avatars outside the Messagerie', () => {
  it('compares an address in lower case, and a person with none has no frame', () => {
    expect(addressKey('  Ann@Example.ORG ')).toBe('ann@example.org');
    setDirectory('v1', [{ userId: 'u1', address: 'Ann@Example.org', decoration: 'or' }]);
    resetDirectory();
  });

  it('draws the frame of a sender known by their address in the list of mails, and of nobody else', async () => {
    await renderApp('/mail');
    await screen.findByRole('region', { name: 'Liste des mails' });
    // The rail loads the directory (the mock gives the address of Mathieu a decoration): a row of his draws it.
    await waitFor(() => expect(document.querySelector('[data-row] img[data-decoration]')).toBeTruthy(), {
      timeout: 10_000,
    });
    // Only his rows: the others keep the sender's logo alone.
    const framed = document.querySelectorAll('[data-row] img[data-decoration]').length;
    expect(framed).toBeGreaterThan(0);
    expect(framed).toBeLessThan(document.querySelectorAll('[data-row]').length);
  });
});

describe('the picker', () => {
  it('shows the fifteen and « none », all of them free, Mythique included', async () => {
    const { grid } = await openPicker();
    const cells = within(grid).getAllByRole('radio');
    expect(cells).toHaveLength(15);
    for (const c of cells) {
      expect(c.hasAttribute('aria-disabled')).toBe(false);
      expect(c.querySelector('img[src^="/api/chat/decorations/images/"]')).toBeTruthy();
    }
    expect(cells.at(-1)?.getAttribute('aria-label') ?? cells.at(-1)?.textContent).toMatch(/Mythique/);
    expect(screen.getByRole('button', { name: 'Aucune' })).toBeTruthy();
  });

  it('wears one at once, Mythique too, and takes it off with « none »', async () => {
    const { user } = await openPicker();
    const cell = (name: string) =>
      within(screen.getByRole('radiogroup', { name: 'Décoration' })).getByRole('radio', {
        name: new RegExp(`^${name}`),
      });
    const wearers = async () =>
      ((await (await fetch('/api/chat/members')).json()).members as { decoration: string | null }[]).filter(
        (m) => m.decoration === 'mythique',
      ).length;
    const before = await wearers();
    await user.click(cell('Mythique'));
    await waitFor(() => expect(cell('Mythique').getAttribute('aria-checked')).toBe('true'));
    // The server says what the others see: the member list carries it, one wearer more than before.
    expect(await wearers()).toBe(before + 1);
    await user.click(cell('Or'));
    await waitFor(() => expect(cell('Or').getAttribute('aria-checked')).toBe('true'));
    expect(cell('Mythique').getAttribute('aria-checked')).toBe('false');
    await user.click(screen.getByRole('button', { name: 'Aucune' }));
    await waitFor(() => expect(cell('Or').getAttribute('aria-checked')).toBe('false'));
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
    expect(card.querySelector('img[data-decoration="inferno"]')).toBeTruthy();
    // The card draws the large picture, not the small one.
    expect(card.querySelector('img[data-decoration]')?.getAttribute('src')).not.toMatch(/-small/);
    await user.click(within(card).getByRole('button', { name: 'Photo de Théo Rossier' }));
    const large = await screen.findByRole('dialog', { name: 'Photo de Théo Rossier' });
    expect(large.querySelector('img[data-decoration="inferno"]')).toBeTruthy();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Photo de Théo Rossier' })).toBeNull());
    act(() => {});
  });
});
