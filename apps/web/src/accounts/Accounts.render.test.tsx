import { route } from '@plimail/client';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { api } from '../app/api.ts';
import * as fx from '../mocks/fixtures.ts';
import { server } from '../mocks/server.ts';
import { renderApp } from '../test/renderApp.tsx';

const clientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight');
beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 900 });
  Element.prototype.scrollTo ??= () => {};
});
afterAll(() => {
  if (clientHeight) Object.defineProperty(HTMLElement.prototype, 'clientHeight', clientHeight);
});

const nav = () => screen.getByRole('navigation', { name: 'Boîtes aux lettres' });
const names = () =>
  // The account's own button: its row also holds the folder menu (screens/mail/FolderNav.tsx), inside the
  // header that takes a dropped folder (shell/MailNav.tsx).
  [...nav().querySelectorAll('[data-account-row] > [data-folder-drop] > div > button:first-child')].map((b) =>
    b.textContent?.replace(/^[▾▸]/, '').replace(/[\d~].*$/, ''),
  );

/** A server that keeps the order it is given, as the real one does. */
function useOrderedServer(): { saved: string[][] } {
  const saved: string[][] = [];
  let list = fx.accounts.map((a) => ({ ...a }));
  server.use(
    http.get('*/api/accounts', () => HttpResponse.json(list)),
    http.patch('*/api/accounts/order', async ({ request }) => {
      const { ids } = (await request.json()) as { ids: string[] };
      saved.push(ids);
      list = list.map((a) => ({ ...a, sort_order: ids.indexOf(a.id) }));
      return HttpResponse.json({ ok: true });
    }),
  );
  return { saved };
}

describe('the left column', () => {
  it('shows a dot of the account colour on each account, open or folded', async () => {
    await renderApp('/mail');
    await within(nav()).findByRole('button', { name: /^Perso/ });
    const dots = nav().querySelectorAll<HTMLElement>('[data-account-dot]');
    // One per account header, folded or not.
    expect(dots.length).toBe(fx.accounts.length);
    expect(dots[0]?.style.background).toMatch(/rgb|#/);
    expect(new Set([...dots].map((d) => d.style.background)).size).toBeGreaterThan(1);
  });

  it('orders the accounts with Alt and the arrows, and saves the order', async () => {
    const user = userEvent.setup();
    const { saved } = useOrderedServer();
    await renderApp('/mail');
    const perso = await within(nav()).findByRole('button', { name: /^Perso/ });
    perso.focus();
    await user.keyboard('{Alt>}{ArrowDown}{/Alt}');
    await waitFor(() => expect(names().slice(0, 2)).toEqual(['selfhostr', 'Perso']));
    expect(saved[0]?.slice(0, 2)).toEqual([fx.accounts[1]?.id, fx.accounts[0]?.id]);
  });

  it('reorders by dragging a row onto another', async () => {
    useOrderedServer();
    await renderApp('/mail');
    const rows = async () => nav().querySelectorAll<HTMLElement>('[data-account-row]');
    await within(nav()).findByRole('button', { name: /^Perso/ });
    const [first, , third] = [...(await rows())];
    const data = new Map<string, string>();
    const dataTransfer = {
      types: ['application/x-plimail-account'],
      setData: (k: string, v: string) => data.set(k, v),
      getData: (k: string) => data.get(k) ?? '',
      effectAllowed: '',
    };
    if (!first || !third) throw new Error('rows missing');
    third.getBoundingClientRect = () => ({ top: 0, height: 40 }) as DOMRect;
    fireEvent.dragStart(first, { dataTransfer });
    fireEvent.dragOver(third, { dataTransfer, clientY: 35 }); // lower half: after it
    fireEvent.drop(third, { dataTransfer, clientY: 35 });
    await waitFor(() => expect(names().slice(0, 3)).toEqual(['selfhostr', 'Gmail', 'Perso']));
  });

  it('remembers a folded account', async () => {
    const user = userEvent.setup();
    await renderApp('/mail');
    const perso = await within(nav()).findByRole('button', { name: /^Perso/, expanded: true });
    await user.click(perso);
    expect(perso.getAttribute('aria-expanded')).toBe('false');
    expect(localStorage.getItem('plimail.nav.accounts')).toBe(
      JSON.stringify({ [fx.accounts[0]?.id as string]: false }),
    );
  });

  it('does not present a stale count as sure, nor an unknown one at all', async () => {
    const [a, b] = fx.accounts;
    server.use(
      http.get('*/api/mail/unread-counts', () =>
        HttpResponse.json({
          ...fx.unreadCounts,
          byAccount: { ...fx.unreadCounts.byAccount, [b?.id as string]: null },
          snapshots: {
            [a?.id as string]: {
              totalCount: 9,
              revision: '1',
              attemptRevision: '2',
              observedAt: '2026-11-30T08:00:00.000Z',
              stale: true,
              known: true,
            },
          },
          complete: false,
        }),
      ),
    );
    await renderApp('/mail');
    const perso = await within(nav()).findByRole('button', { name: /^Perso/ });
    expect(perso.textContent).toContain('3');
    expect(perso.textContent).not.toContain('~');
    // faint, and said to be unconfirmed: never the current number
    expect(perso.querySelector('[title]')?.getAttribute('title')).toMatch(/Pas confirmé par le serveur/);
    const selfhostr = within(nav()).getByRole('button', { name: /^selfhostr/ });
    expect(selfhostr.textContent).not.toMatch(/\d/);
    // The total hides while an account behind it is unknown.
    expect(within(nav()).getByRole('link', { name: 'Toutes les boîtes' })).toBeTruthy();
  });
});

describe('the unified inbox', () => {
  it('marks each row with its account and has no account filter (#73)', async () => {
    await renderApp('/mail');
    const list = await screen.findByRole('region', { name: 'Liste des mails' });
    await within(list).findAllByRole('link', { name: /Perso|selfhostr|Gmail/ });
    expect(list.querySelectorAll('[data-account-mark]').length).toBeGreaterThan(0);
    expect(within(list).queryByRole('group', { name: 'Filtrer par compte' })).toBeNull();
  });

  it('keeps the account name but drops its colour when the setting is off', async () => {
    await api.call(route('auth.patchPreferences'), { body: { showAccountColors: false } });
    try {
      await renderApp('/mail');
      const list = await screen.findByRole('region', { name: 'Liste des mails' });
      await within(list).findAllByRole('link', { name: /Perso|selfhostr|Gmail/ });
      expect(list.querySelectorAll('[data-account-mark]').length).toBeGreaterThan(0);
      expect(list.querySelector('[data-account-mark]')?.textContent).toMatch(/\S/);
      expect(list.querySelector('[data-account-mark] [data-account-dot]')).toBeNull();
    } finally {
      await api.call(route('auth.patchPreferences'), { body: { showAccountColors: true } });
    }
  });

  it('shows no mark or filter in the folder of one account', async () => {
    await renderApp(`/mail/${fx.accounts[0]?.id}/INBOX`);
    const list = await screen.findByRole('region', { name: 'Liste des mails' });
    await within(list).findAllByRole('link');
    expect(list.querySelector('[data-account-mark]')).toBeNull();
    expect(within(list).queryByRole('group', { name: 'Filtrer par compte' })).toBeNull();
  });
});

describe('going to an account', () => {
  it('jumps with g then a digit, in the order of the left column', async () => {
    const user = userEvent.setup();
    const { router, queryClient } = await renderApp('/calendar');
    await waitFor(() => expect(queryClient.getQueryData(['accounts.list'])).toBeTruthy());
    await user.keyboard('g2');
    await waitFor(() => expect(router.state.location.pathname).toBe(`/mail/${fx.accounts[1]?.id}/INBOX`));
  });

  it('does not jump while typing in a field', async () => {
    const user = userEvent.setup();
    const { router, queryClient } = await renderApp('/calendar');
    await waitFor(() => expect(queryClient.getQueryData(['accounts.list'])).toBeTruthy());
    const field = document.createElement('input');
    document.body.append(field);
    field.focus();
    await user.keyboard('g2');
    expect(router.state.location.pathname).toBe('/calendar');
    field.remove();
  });

  it('is in the palette as "Aller au compte"', async () => {
    const user = userEvent.setup();
    const { router } = await renderApp('/calendar');
    await user.keyboard('{Control>}k{/Control}');
    await user.keyboard('aller au compte gmail');
    const dialog = await screen.findByRole('dialog', { name: 'Palette de commandes' });
    await waitFor(() =>
      expect(within(dialog).getAllByRole('menuitem')[0]?.textContent).toContain('Aller au compte Gmail'),
    );
    await user.keyboard('{Enter}');
    await waitFor(() => expect(router.state.location.pathname).toBe(`/mail/${fx.accounts[2]?.id}/INBOX`));
  });
});
