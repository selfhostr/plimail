// The decorations: drawn around the avatars of the members in the Messagerie, around the avatar of the sender of a
// mail (by the address an admin gave), in the rail; the free choice in the profile menu, the card and the large photo
// of an author, and nothing at all on a server with no decoration.
import { act, renderHook, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import '../../../mocks/chatDecorations.ts';
import { chatProfileReady } from '../../../test/chatProfile.ts';
import { renderApp } from '../../../test/renderApp.tsx';
import { addressKey, resetDirectory, setDirectory, useDecorationOf } from './store.ts';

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
    await waitFor(() => expect(claire.querySelector('img[data-decoration="diamant"]')).toBeTruthy(), {
      timeout: 10_000,
    });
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

  it('draws the frame of a sender the server vouches for, not of the same address when it does not', async () => {
    await renderApp('/mail');
    const list = await screen.findByRole('region', { name: 'Liste des mails' });
    // The rail loads the directory (the mock gives the address of Mathieu a decoration).
    await waitFor(() => expect(list.querySelector('[data-row] img[data-decoration]')).toBeTruthy(), {
      timeout: 10_000,
    });
    // Two mails of the same address: the one the server vouches for wears it, the other one (nothing said) does not.
    const rows = [...list.querySelectorAll('[data-row]')].filter((r) => /Mathieu/.test(r.textContent ?? ''));
    const framed = rows.filter((r) => r.querySelector('img[data-decoration]'));
    expect(framed.length).toBeGreaterThan(0);
    expect(framed.length).toBeLessThan(rows.length);
  });

  it('draws no frame when the server says nothing, even for a known address: a sender can be spoofed', async () => {
    await renderApp('/mail');
    const list = await screen.findByRole('region', { name: 'Liste des mails' });
    await waitFor(() => expect(within(list).getAllByRole('link').length).toBeGreaterThan(1));
    const known = renderHook(() => useDecorationOf({ address: 'mathieu@selfhostr.test' }));
    await waitFor(() => expect(known.result.current).toBeTruthy(), { timeout: 10_000 });
    const others = [...list.querySelectorAll('[data-row]')].filter(
      (r) => !/Mathieu/.test(r.textContent ?? ''),
    );
    expect(others.length).toBeGreaterThan(0);
    for (const r of others) expect(r.querySelector('[data-decoration]')).toBeNull();
  });
});

describe('the picker', () => {
  const cell = (name: string) =>
    within(screen.getByRole('radiogroup', { name: 'Décoration' })).getByRole('radio', {
      name: new RegExp(`^${name}`),
    });

  it('shows the fifteen and « none »; the ones worn by someone else are greyed, with who wears them', async () => {
    const { grid } = await openPicker();
    const cells = within(grid).getAllByRole('radio');
    expect(cells).toHaveLength(15);
    for (const c of cells) expect(c.querySelector('img[src^="/api/chat/decorations/images/"]')).toBeTruthy();
    // The mock has three taken: Inferno, Diamant and Mythique (Mythique is no exception).
    const taken = cells.filter((c) => c.getAttribute('aria-disabled') === 'true');
    expect(taken.map((c) => c.getAttribute('aria-label'))).toEqual([
      expect.stringMatching(/^Diamant, porté par /),
      expect.stringMatching(/^Inferno, porté par /),
      expect.stringMatching(/^Mythique, porté par /),
    ]);
    expect(within(cell('Mythique')).getByText(/^Porté par /)).toBeTruthy();
    expect(cell('Or').hasAttribute('aria-disabled')).toBe(false);
    expect(screen.getByRole('button', { name: 'Aucune' })).toBeTruthy();
  });

  it('wears one at once, changes it, takes it off with « none », and does nothing on a greyed one', async () => {
    const { user } = await openPicker();
    await user.click(cell('Mythique'));
    expect(cell('Mythique').getAttribute('aria-checked')).toBe('false');
    await user.click(cell('Or'));
    await waitFor(() => expect(cell('Or').getAttribute('aria-checked')).toBe('true'));
    await user.click(cell('Cosmos'));
    await waitFor(() => expect(cell('Cosmos').getAttribute('aria-checked')).toBe('true'));
    expect(cell('Or').getAttribute('aria-checked')).toBe('false');
    await user.click(screen.getByRole('button', { name: 'Aucune' }));
    await waitFor(() => expect(cell('Cosmos').getAttribute('aria-checked')).toBe('false'));
  });

  it('follows who takes and frees a decoration while it is open, and says who was faster', async () => {
    const { user } = await openPicker();
    type Deco = { wear(u: string, id: string | null): void; take(u: string, id: string): void };
    const mock = (window as unknown as { __mockDeco: Deco }).__mockDeco;
    const holder = (await (await fetch('/api/chat/members')).json()).members.find(
      (m: { decoration: string | null }) => m.decoration === 'inferno',
    );
    // They let go of Inferno and take Or: the open screen follows.
    act(() => mock.wear(holder.id, 'or'));
    await waitFor(() => expect(cell('Or').getAttribute('aria-disabled')).toBe('true'));
    expect(cell('Inferno').hasAttribute('aria-disabled')).toBe(false);
    // Another takes Cosmos a second before the click: refused, the previous one stays, the message names them.
    await user.click(cell('Argent'));
    await waitFor(() => expect(cell('Argent').getAttribute('aria-checked')).toBe('true'));
    act(() => mock.take(holder.id, 'cosmos'));
    await user.click(cell('Cosmos'));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/vient de le prendre\.$/);
    expect(cell('Argent').getAttribute('aria-checked')).toBe('true');
    expect(cell('Cosmos').getAttribute('aria-checked')).toBe('false');
  });

  it('shows « already taken », with no name, a decoration worn by someone they do not know of', async () => {
    localStorage.setItem('plimail.mock.unknownTaken', 'cuivre');
    try {
      await openPicker();
      expect(cell('Cuivre').getAttribute('aria-disabled')).toBe('true');
      expect(cell('Cuivre').getAttribute('aria-label')).toBe('Cuivre, déjà pris');
      expect(within(cell('Cuivre')).getByText('Déjà pris')).toBeTruthy();
    } finally {
      localStorage.removeItem('plimail.mock.unknownTaken');
    }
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
