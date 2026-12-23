// Messages of emoji alone in the Messagerie, and in the replies of a post: large by count, text left as it is.
import { screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import * as fx from '../../mocks/fixtures.ts';
import { renderApp } from '../../test/renderApp.tsx';

const GENERAL = '00000000-0000-4000-8000-000000007102';
const send = (id: string, body: object) =>
  fetch(`/api/chat/conversations/${id}/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }).then((r) => r.json() as Promise<{ message: { id: string } }>);

describe('emoji alone in a message', () => {
  it('are large by count, and text with an emoji stays text', async () => {
    await send(GENERAL, { text: '😀🎉👍' });
    await send(GENERAL, { text: '👨‍👩‍👧 🇨🇭 🙏🏽 🔥 😍 🎂' });
    await send(GENERAL, { text: '😀😀😀😀😀😀😀😀😀😀😀' });
    await send(GENERAL, { text: 'Bravo 🎉' });
    await renderApp(`/chat?c=${GENERAL}`);
    await screen.findByText('Bravo 🎉');
    await waitFor(() => expect(document.querySelectorAll('[data-size="huge"]')).toHaveLength(1));
    expect(document.querySelectorAll('[data-size="big"]')).toHaveLength(1);
    const huge = document.querySelector('[data-size="huge"]') as HTMLElement;
    expect(within(huge).getAllByRole('button')).toHaveLength(3);
    // Six emoji counted by grapheme: a family, a flag and a skin tone are one each.
    const big = document.querySelector('[data-size="big"]') as HTMLElement;
    expect(within(big).getAllByRole('button')).toHaveLength(6);
    // Eleven are drawn as text.
    expect(screen.getByText('😀'.repeat(11))).toBeTruthy();
  });

  it('are large in the reply of a post too', async () => {
    const user = userEvent.setup();
    const created = await fetch('/api/chat/teams', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'forum', memberIds: [fx.me.id], posts: true }),
    });
    const id = ((await created.json()) as { team: { id: string } }).team.id;
    const post = await send(id, { title: 'Question', text: 'Qui vient ?' });
    await send(id, { parentId: post.message.id, text: '🙋🙋' });
    await renderApp(`/chat?c=${id}`);
    await user.click(await screen.findByRole('button', { name: /^Question/ }));
    await waitFor(() => expect(document.querySelector('[data-size="huge"]')).toBeTruthy());
  });
});
