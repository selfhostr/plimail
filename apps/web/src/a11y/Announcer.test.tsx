import { route } from '@plimail/client';
import { act, waitFor } from '@testing-library/react';
import { HttpResponse, http } from 'msw';
import { describe, expect, it } from 'vitest';
import * as fx from '../mocks/fixtures.ts';
import { server } from '../mocks/server.ts';
import { renderApp } from '../test/renderApp.tsx';
import { announce } from './announce.ts';

const region = () => document.querySelector('[data-announcer]');

describe('the page announcer', () => {
  it('reads out new mail on any screen, not the first count nor mail being read', async () => {
    let total = fx.unreadCounts.total;
    server.use(
      http.get(`*${route('mail.unreadCounts').path}`, () => HttpResponse.json({ ...fx.unreadCounts, total })),
    );
    const { queryClient } = await renderApp('/calendar');
    await waitFor(() => expect(queryClient.getQueryData(['mail.unreadCounts'])).toBeTruthy());
    expect(region()?.textContent).toBe('');
    total -= 2;
    await act(() => queryClient.invalidateQueries({ queryKey: ['mail.unreadCounts'] }));
    expect(region()?.textContent).toBe('');
    total += 3;
    await act(() => queryClient.invalidateQueries({ queryKey: ['mail.unreadCounts'] }));
    await waitFor(() => expect(region()?.textContent).toBe(`3 nouveaux mails, ${total} non lus`));
    expect(region()?.getAttribute('aria-live')).toBe('polite');
  });

  it('reads the same message out again', async () => {
    await renderApp('/contacts');
    act(() => announce('Lancée'));
    const first = region()?.firstElementChild;
    act(() => announce('Lancée'));
    expect(region()?.textContent).toBe('Lancée');
    expect(region()?.firstElementChild).not.toBe(first);
  });
});
