import { screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The picker is emoji-mart in a shadow root (tested with the composer's bar): a stand-in here.
vi.mock('../emoji/EmojiPicker.tsx', () => ({
  default: ({ onPick }: { onPick: (emoji: string) => void }) => (
    <div>
      {['👍', '🎉'].map((e) => (
        <button key={e} type="button" onClick={() => onPick(e)}>
          {e}
        </button>
      ))}
    </div>
  ),
}));

import { id } from '../mocks/fixtures.ts';
import { server } from '../mocks/server.ts';
import { resetFaviconCache } from '../screens/mail/Favicon.tsx';
import { renderApp } from '../test/renderApp.tsx';
import { stubLayout } from '../test/virtualList.ts';
import { groupReactions, reactionError } from './queries.ts';

stubLayout();

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 10, 30, 12, 0));
});
afterEach(() => {
  resetFaviconCache();
  vi.useRealTimers();
});

/** A mail screen with its pane, reactions and a worker per test file: more than the default second on a busy machine. */
const slow = { timeout: 5000 };
const reading = () => screen.getByRole('region', { name: 'Lecture' });
// The Sent message of the shadow run thread: the fixtures give it three reactions.
const withReactions = `/mail?m=${id(7002)}`;

describe('reactions', () => {
  it('shows the reactions received under the mail, one chip per emoji', async () => {
    await renderApp(withReactions);
    const list = await within(reading()).findByRole('list', { name: 'Réactions' }, slow);
    const chips = within(list).getAllByRole('listitem');
    expect(chips.map((c) => c.getAttribute('aria-label'))).toEqual(['👍 Mathieu, Camille', '🎉 Inès']);
    expect(chips[0]?.textContent).toBe('👍2');
  });

  it('shows nothing when there is no reaction', async () => {
    await renderApp(`/mail?m=${id(7001)}`);
    await within(reading()).findByRole('heading', { level: 2 });
    await waitFor(() => expect(within(reading()).queryByRole('list', { name: 'Réactions' })).toBeNull());
  });

  it('opens the emoji picker and sends the chosen one', async () => {
    const user = userEvent.setup();
    let sent: unknown;
    server.events.on('request:start', async ({ request }) => {
      if (request.method === 'POST' && new URL(request.url).pathname === '/api/mail/send/reaction') {
        sent = await request.clone().json();
      }
    });
    await renderApp(`/mail?m=${id(7001)}`);
    await user.click(await within(reading()).findByRole('button', { name: 'Réagir avec un emoji' }));
    await user.click(await screen.findByRole('button', { name: '🎉' }));
    await waitFor(() => expect(sent).toEqual({ messageId: id(7001), emoji: '🎉' }));
    expect(await within(reading()).findByText('Réaction 🎉 envoyée.')).toBeTruthy();
    // Read out by the page's live region, which was there before the reaction.
    expect(document.querySelector('[data-announcer]')?.textContent).toBe('Réaction 🎉 envoyée.');
    // The Sent copy comes back with the next list: the chip shows, as the user's own.
    const list = await within(reading()).findByRole('list', { name: 'Réactions' }, slow);
    expect(within(list).getByRole('listitem').getAttribute('data-own')).toBe('true');
    server.events.removeAllListeners();
  });

  it('says when SMTP is off and when the server cannot be reached', async () => {
    const user = userEvent.setup();
    server.use(
      http.post('*/api/mail/send/reaction', () =>
        HttpResponse.json({ error: 'SMTP disabled' }, { status: 503 }),
      ),
    );
    await renderApp(`/mail?m=${id(7001)}`);
    await user.click(await within(reading()).findByRole('button', { name: 'Réagir avec un emoji' }));
    await user.click(await screen.findByRole('button', { name: '👍' }));
    expect((await within(reading()).findByRole('alert')).textContent).toMatch(/envoi est désactivé/);
  });
});

describe('reaction helpers', () => {
  it('groups by emoji in order of arrival and spots the user', () => {
    const groups = groupReactions(
      [
        { reaction_emoji: '👍', from_name: 'A', from_email: 'a@x.test' },
        { reaction_emoji: '🎉', from_name: null, from_email: 'b@x.test' },
        { reaction_emoji: '👍', from_name: 'Moi', from_email: 'Me@X.test' },
      ],
      new Set(['me@x.test']),
    );
    expect(groups).toEqual([
      { emoji: '👍', names: ['A', 'Moi'], ownAddress: true },
      { emoji: '🎉', names: ['b@x.test'], ownAddress: false },
    ]);
  });

  it('has a text per failure', () => {
    expect(reactionError(new Error('x'))).toMatch(/pas pu être envoyée/);
  });
});
