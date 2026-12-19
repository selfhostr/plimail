import { route } from '@plimail/client';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../app/api.ts';
import { accounts, id, preferences } from '../../mocks/fixtures.ts';
import { preferencePatches, resetPreferences } from '../../mocks/handlers.ts';
import * as mail from '../../mocks/mailFixtures.ts';
import { server } from '../../mocks/server.ts';
import { renderApp } from '../../test/renderApp.tsx';
import { avatarHue, resetFaviconCache } from './Favicon.tsx';
import { flushHeld } from './undo.ts';

/** Archive, move and delete wait for the undo bar; this lets them go now. */
function send() {
  act(() => flushHeld());
}

const thread = id(7001);
const bank = id(7101);
const selfhostr = accounts[1]?.id as string;

/** Every request the app sends, as "METHOD /path". */
let calls: string[] = [];

// jsdom lays nothing out: give the list's scroll box a height so that the virtualizer draws its rows.
const clientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight');
beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 900 });
  Element.prototype.scrollTo ??= () => {};
});
afterAll(() => {
  if (clientHeight) Object.defineProperty(HTMLElement.prototype, 'clientHeight', clientHeight);
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 10, 30, 12, 0)); // Monday 30 November 2026, noon
  calls = [];
  server.events.on('request:start', ({ request }) => {
    calls.push(`${request.method} ${new URL(request.url).pathname}`);
  });
});
afterEach(() => {
  resetPreferences();
  server.events.removeAllListeners();
  resetFaviconCache();
  vi.useRealTimers();
});

function list() {
  return screen.getByRole('region', { name: 'Liste des mails' });
}

function reading() {
  return screen.getByRole('region', { name: 'Lecture' });
}

function link(name: RegExp) {
  return within(list()).findByRole('link', { name });
}

function rowOf(el: HTMLElement): HTMLElement {
  const row = el.closest<HTMLElement>('[data-row]');
  if (!row) throw new Error('not in a row');
  return row;
}

const opener = id(7003);
const sent = id(7002);
const newest = id(7001);

/** The body of each POST the app sends, by "METHOD /path". */
let bodies: Record<string, unknown[]> = {};
beforeEach(() => {
  bodies = {};
  server.events.on('request:start', ({ request }) => {
    if (request.method !== 'POST') return;
    void request
      .clone()
      .json()
      .then((b) => {
        const k = `POST ${new URL(request.url).pathname}`;
        bodies[k] = [...(bodies[k] ?? []), b];
      })
      .catch(() => {});
  });
});

// No `threadedView` stored: what a user who never touched the setting has.
const unset = () => {
  const { groupByConversation: _g, ...rest } = preferences;
  server.use(http.get('*/api/auth/preferences', () => HttpResponse.json(rest)));
};

describe('one row per mail', () => {
  it('is the default: each mail of a conversation has its own row, and no conversation badge', async () => {
    unset();
    const asked: URLSearchParams[] = [];
    server.events.on('request:start', ({ request }) => {
      const url = new URL(request.url);
      if (url.pathname === '/api/mail/messages') asked.push(url.searchParams);
    });
    await renderApp('/mail');
    expect(await link(/^Mathieu, Re: shadow run G3, 09:52/)).toBeTruthy();
    expect(await link(/^Mathieu, shadow run G3, /)).toBeTruthy();
    expect(within(list()).queryByText(/^Conversation de/)).toBeNull();
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.every((q) => !q.has('threaded'))).toBe(true);
  });

  it('opens the mail first and folds the other mails of its conversation under it', async () => {
    unset();
    await renderApp(`/mail?m=${newest}`);
    expect(
      await within(reading()).findByRole('heading', { level: 2, name: 'Re: shadow run G3' }),
    ).toBeTruthy();
    expect(await within(reading()).findByText('Autres mails de cette conversation')).toBeTruthy();
    // Both other mails are one folded line each, not opened cards.
    expect(within(reading()).getAllByTitle('Contenu du mail')).toHaveLength(1);
    expect(calls).toContain('GET /api/mail/thread');
  });

  it('selects, in the list, the folded mail that is in this folder', async () => {
    unset();
    const { router } = await renderApp(`/mail?m=${newest}`);
    await within(reading()).findByText('Autres mails de cette conversation');
    const line = (await within(reading()).findAllByRole('button')).find((b) =>
      /Voici la PR du shadow run/.test(b.textContent ?? ''),
    );
    expect(line).toBeTruthy();
    await userEvent.click(line as HTMLElement);
    await waitFor(() => expect(router.state.location.search).toMatchObject({ m: opener }));
  });

  it('fetches the body of a folded mail when the pointer rests on its line, and reads nothing', async () => {
    unset();
    await renderApp(`/mail?m=${newest}`);
    await within(reading()).findByText('Autres mails de cette conversation');
    // The Sent mail is not a row of the list: nothing but its line can ask for it.
    await within(reading()).findAllByRole('button', { expanded: false });
    const line = reading().querySelector<HTMLElement>(`#mail-${sent}`);
    expect(line).toBeTruthy();
    const bodyOf = (m: string) => `GET /api/mail/messages/${m}/body`;
    await waitFor(() => expect(calls).toContain(bodyOf(newest)));
    expect(calls).not.toContain(bodyOf(sent));
    await userEvent.hover(line as HTMLElement);
    await waitFor(() => expect(calls).toContain(bodyOf(sent)));
    // Fetched, not opened: it is not marked read, and its line is still folded.
    expect(calls.filter((c) => c.includes(sent) && /\/read$/.test(c))).toEqual([]);
    expect(line?.getAttribute('aria-expanded')).toBe('false');
  });

  it('archives exactly the selected mail of a 3-mail conversation and leaves the other two', async () => {
    unset();
    await renderApp(`/mail?m=${newest}`);
    await userEvent.click(await within(reading()).findByRole('button', { name: 'Archiver' }));
    send();
    await waitFor(() => expect(calls).toContain('POST /api/mail/messages/bulk-archive'));
    expect(bodies['POST /api/mail/messages/bulk-archive']).toEqual([{ ids: [newest] }]);
    // Never by thread: no request that would take the whole conversation.
    expect(calls.filter((c) => /threads/.test(c))).toEqual([]);
    expect(mail.findMail(newest)).toBeUndefined();
    expect(mail.findMail(opener)).toBeDefined();
    expect(mail.findMail(sent)).toBeDefined();
    expect(mail.findMail(opener)?.folder).toBe('INBOX');
    expect(mail.findMail(sent)?.folder).toBe('Sent');
  });

  it('keeps grouping a conversation as one row, whole-thread actions included, when the setting is on', async () => {
    await renderApp('/mail'); // fixtures say groupByConversation: true
    const row = await within(list()).findByRole('link', {
      name: /^Mathieu, moi, Re: shadow run G3, Conversation de 3 mails/,
    });
    expect(row).toBeTruthy();
  });
});
