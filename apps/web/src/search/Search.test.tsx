import { screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { accounts } from '../mocks/fixtures.ts';
import { server } from '../mocks/server.ts';
import { resetFaviconCache } from '../screens/mail/Favicon.tsx';
import { renderApp } from '../test/renderApp.tsx';
import { stubLayout } from '../test/virtualList.ts';
import { ALL_ACCOUNTS, asRow, searchErrorText, searchParams } from './queries.ts';

stubLayout();

/** Every request the app sends, as "METHOD /path?query". */
let calls: string[] = [];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 10, 30, 12, 0));
  calls = [];
  server.events.on('request:start', ({ request }) => {
    const url = new URL(request.url);
    calls.push(`${request.method} ${url.pathname}${url.search}`);
  });
});
afterEach(() => {
  server.events.removeAllListeners();
  resetFaviconCache();
  vi.useRealTimers();
});

const list = () => screen.getByRole('region', { name: 'Liste des mails' });
const field = () => within(list()).getByRole('searchbox', { name: 'Rechercher' });

describe('search in the mail list', () => {
  it('shows the results of ?q= in the list, from /api/search, in place of the folder', async () => {
    await renderApp('/mail?q=raiffeisen');
    expect(await within(list()).findByRole('link', { name: /^Banque Raiffeisen,/ })).toBeTruthy();
    expect(within(list()).queryByRole('link', { name: /^Mathieu/ })).toBeNull();
    expect((field() as HTMLInputElement).value).toBe('raiffeisen');
    expect(calls.some((c) => c.startsWith('GET /api/search?') && c.includes('q=raiffeisen'))).toBe(true);
    expect(calls.some((c) => c.startsWith('GET /api/mail/messages?'))).toBe(false);
  });

  it('sends the operators as typed, and Enter searches at once and writes ?q= in the URL', async () => {
    const { router } = await renderApp('/mail');
    await within(list()).findByRole('link', {
      name: /^Mathieu, moi, Re: shadow run G3, Conversation de 3 mails/,
    });
    await userEvent.type(field(), 'from:mathieu has:attachment{Enter}');
    await waitFor(() => expect(router.state.location.search).toEqual({ q: 'from:mathieu has:attachment' }));
    expect((await within(list()).findAllByRole('link', { name: /^Mathieu,/ })).length).toBeGreaterThan(0);
    const sent = calls.find((c) => c.startsWith('GET /api/search?')) ?? '';
    expect(new URL(sent, 'http://x').searchParams.get('q')).toBe('from:mathieu has:attachment');
  });

  it('searches every folder of the open account, not just the open one', async () => {
    const selfhostr = accounts[1]?.id as string;
    await renderApp(`/mail/${selfhostr}/INBOX?q=shadow`);
    expect((await within(list()).findAllByRole('link', { name: /^Mathieu,/ })).length).toBeGreaterThan(0);
    // The reply sits in Sent: found from the inbox.
    expect(
      (await within(list()).findAllByRole('link', { name: /Re: shadow run G3/ })).length,
    ).toBeGreaterThan(0);
    const sent = new URL(calls.find((c) => c.startsWith('GET /api/search?')) ?? '', 'http://x');
    expect(sent.searchParams.get('accountId')).toBe(selfhostr);
    expect(sent.searchParams.has('folder')).toBe(false);
  });

  it('searches every account from the unified view', async () => {
    await renderApp('/mail?q=shadow');
    await within(list()).findAllByRole('link', { name: /^Mathieu,/ });
    const sent = new URL(calls.find((c) => c.startsWith('GET /api/search?')) ?? '', 'http://x');
    expect(sent.searchParams.has('accountId')).toBe(false);
    expect(sent.searchParams.has('folder')).toBe(false);
  });

  it('searchParams: the account of the screen by default, every account on request, the folder only from Trash', () => {
    const scope = { accountId: 'a1', folder: 'INBOX' };
    expect(searchParams('x', scope)).toEqual({ q: 'x', accountId: 'a1' });
    expect(searchParams('x', scope, ALL_ACCOUNTS)).toEqual({ q: 'x' });
    expect(searchParams('x', scope, 'a2')).toEqual({ q: 'x', accountId: 'a2' });
    expect(searchParams('x', { folder: 'INBOX' })).toEqual({ q: 'x' });
    expect(searchParams('x', { accountId: 'a1', folder: 'Trash' }, '', true)).toEqual({
      q: 'x',
      accountId: 'a1',
      folder: 'Trash',
    });
  });

  it('keeps ?q= when a result is opened, and Échap empties the field and the URL', async () => {
    const { router } = await renderApp('/mail?q=raiffeisen');
    await userEvent.click(await within(list()).findByRole('link', { name: /^Banque Raiffeisen,/ }));
    expect(router.state.location.search).toMatchObject({ q: 'raiffeisen' });
    expect(router.state.location.search).toHaveProperty('m');
    await userEvent.click(field());
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(router.state.location.search).not.toHaveProperty('q'));
    expect(
      await within(list()).findByRole('link', {
        name: /^Mathieu, moi, Re: shadow run G3, Conversation de 3 mails/,
      }),
    ).toBeTruthy();
  });

  it('says that nothing matched', async () => {
    await renderApp('/mail?q=zzzzzz');
    expect(await within(list()).findByText('Aucun résultat')).toBeTruthy();
    expect(within(list()).getByText(/Aucun mail ne correspond à « zzzzzz »/)).toBeTruthy();
  });

  it('explains a 503 SearchTimeoutError, and searches again on demand', async () => {
    let fail = true;
    server.use(
      http.get('*/api/search', () =>
        fail
          ? HttpResponse.json({ error: 'Search timed out', name: 'SearchTimeoutError' }, { status: 503 })
          : undefined,
      ),
    );
    await renderApp('/mail?q=raiffeisen');
    expect((await within(list()).findByRole('alert')).textContent).toBe(
      'La recherche a pris trop de temps. Précisez la requête (un expéditeur, une date) et réessayez.',
    );
    fail = false;
    await userEvent.click(within(list()).getByRole('button', { name: 'Réessayer' }));
    expect(await within(list()).findByRole('link', { name: /^Banque Raiffeisen,/ })).toBeTruthy();
  });
});

describe('search results as rows', () => {
  it('fills what a search does not carry', () => {
    const row = asRow({
      id: '00000000-0000-4000-8000-000000000001',
      uid: '1',
      folder: 'INBOX',
      message_id: null,
      subject: 's',
      from_name: null,
      from_email: null,
      to_addresses: null,
      cc_addresses: null,
      reply_to: null,
      in_reply_to: null,
      thread_references: null,
      date: null,
      snippet: null,
      is_read: true,
      is_starred: false,
      has_attachments: false,
      account_id: '00000000-0000-4000-8000-000000000002',
      account_name: 'a',
      account_email: 'a@b.test',
      account_color: '#fff',
      delivery_addresses: null,
      thread_id: 'x',
    });
    expect(row).not.toHaveProperty('thread_id');
    expect(row).toMatchObject({ category: null, is_bulk: null, has_contact_photo: false });
  });

  it('has a text for each way a search fails', async () => {
    const { ApiError } = await import('@plimail/client');
    const text = (status: number) => searchErrorText(new ApiError('search.messages', status, { error: 'x' }));
    expect(text(503)).toMatch(/trop de temps/);
    expect(text(429)).toMatch(/Trop de recherches/);
    expect(text(400)).toMatch(/trop longue/);
    expect(text(500)).toMatch(/échoué/);
  });
});
