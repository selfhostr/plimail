// The pages of the list, one after the other: each asked once, and never forgotten, whatever happens to a request.
import { act, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { delay, HttpResponse, http } from 'msw';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { flatList } from '../../mocks/mailFixtures.ts';
import { server } from '../../mocks/server.ts';
import { renderApp } from '../../test/renderApp.tsx';

const clientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight');
beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 900 });
  Element.prototype.scrollTo ??= () => {};
});
afterAll(() => {
  if (clientHeight) Object.defineProperty(HTMLElement.prototype, 'clientHeight', clientHeight);
});

const TOTAL = 60;
const PAGE = 20;
const [model] = flatList(new Date(), { limit: 1 }).messages;
const rowId = (n: number) => `00000000-0000-4000-8000-${String(500_000 + n).padStart(12, '0')}`;

/** The offset of each request, and what the second page does before it answers. */
let asked: number[] = [];
let second: () => Promise<Response | undefined>;
beforeEach(() => {
  asked = [];
  second = async () => undefined;
  server.use(
    http.get('*/api/mail/messages', async ({ request }) => {
      const offset = Number(new URL(request.url).searchParams.get('offset') ?? 0);
      asked.push(offset);
      const instead = offset === PAGE ? await second() : undefined;
      if (instead) return instead;
      const messages = Array.from({ length: Math.min(PAGE, TOTAL - offset) }, (_, i) => ({
        ...model,
        id: rowId(offset + i),
        subject: `Sujet ${offset + i}`,
        thread_id: null,
        message_id: `<${offset + i}@pages.test>`,
      }));
      return HttpResponse.json({ messages, total: TOTAL, groups: messages.length } as never);
    }),
  );
});

const last = () => document.querySelector(`[data-row="${rowId(TOTAL - 1)}"]`);
const list = () => screen.getByRole('region', { name: 'Liste des mails' });

it('asks for each page once, a slow second one too', async () => {
  second = async () => {
    await delay(300);
    return undefined;
  };
  await renderApp('/mail');
  await waitFor(() => expect(last()).not.toBeNull());
  expect(asked).toEqual([0, 20, 40]);
});

it('goes on after a second page that failed, from the button', async () => {
  let fails = true;
  second = async () => (fails ? HttpResponse.json({ error: 'down' }, { status: 500 }) : undefined);
  await renderApp('/mail');
  const retry = await within(list()).findByRole('button', { name: 'Réessayer' });
  const before = asked.filter((o) => o === PAGE).length;
  // It does not ask in a loop meanwhile.
  await new Promise((done) => setTimeout(done, 200));
  expect(asked.filter((o) => o === PAGE)).toHaveLength(before);
  fails = false;
  await userEvent.setup().click(retry);
  await waitFor(() => expect(last()).not.toBeNull());
});

it('goes on when the list is read again while the second page is on its way', async () => {
  let held = true;
  second = async () => {
    if (!held) return undefined;
    held = false;
    await delay(400);
    return undefined;
  };
  const { queryClient } = await renderApp('/mail');
  await waitFor(() => expect(asked).toContain(PAGE));
  // The request of the second page is given up for this one, whose answer changes nothing on screen.
  await act(() => queryClient.invalidateQueries({ queryKey: ['mail.listMessages'] }));
  await waitFor(() => expect(last()).not.toBeNull());
});

it('goes on when the end of the list comes near while the list is read again', async () => {
  const { queryClient } = await renderApp('/mail');
  await waitFor(() => expect(last()).not.toBeNull());
  asked = [];
  // Back to one page, as after a long scroll (app/longLists.ts), read again at the same moment.
  await act(async () => {
    const entry = queryClient
      .getQueriesData<{ pages: unknown[]; pageParams: unknown[] }>({ queryKey: ['mail.listMessages'] })
      .find(([, data]) => data && data.pages.length > 1);
    if (!entry?.[1]) throw new Error('no list');
    const again = queryClient.invalidateQueries({ queryKey: ['mail.listMessages'] });
    queryClient.setQueryData(entry[0], {
      pages: entry[1].pages.slice(0, 1),
      pageParams: entry[1].pageParams.slice(0, 1),
    });
    await again;
  });
  await waitFor(() => expect(last()).not.toBeNull());
});
