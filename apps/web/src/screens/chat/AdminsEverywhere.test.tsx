// The organisation admins are in every team and closed room (specs/api/chat.md#organisation-admins): the dialogs show
// them chosen and locked, and send them.

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { describe, expect, it } from 'vitest';
import { server } from '../../mocks/server.ts';
import type { ChatMember } from './api.ts';
import { TeamDialog } from './Dialogs.tsx';
import { RoomDialog } from './RoomDialog.tsx';

const person = (id: string, name: string, role: ChatMember['role']): ChatMember => ({
  id,
  username: name.toLowerCase(),
  displayName: name,
  role,
  online: false,
});
const members = [
  person('a1', 'Alice', 'admin'),
  person('m1', 'Moi', 'member'),
  person('m2', 'Alan', 'member'),
];

const show = (ui: React.ReactElement) =>
  render(<QueryClientProvider client={new QueryClient()}>{ui}</QueryClientProvider>);

describe('the organisation admins', () => {
  it('are in a new team, without a way to take them out', async () => {
    let sent: { memberIds?: string[] } = {};
    server.use(
      http.post('*/api/chat/teams', async ({ request }) => {
        sent = (await request.json()) as typeof sent;
        return HttpResponse.json(
          { team: { id: 't', name: 'Test', memberIds: sent.memberIds, createdBy: 'm1', posts: false } },
          { status: 201 },
        );
      }),
    );
    const user = userEvent.setup();
    show(<TeamDialog members={members} selfId="m1" onClose={() => {}} />);
    expect(screen.getByText('Alice')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Retirer Alice' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Retirer Moi' })).toBeTruthy();
    await user.type(screen.getByRole('textbox', { name: /Nom/ }), 'Test');
    await user.click(screen.getByRole('button', { name: 'Créer' }));
    await waitFor(() => expect(sent.memberIds).toEqual(['a1', 'm1']));
  });

  it('are in a room as soon as it is closed', async () => {
    const user = userEvent.setup();
    show(<RoomDialog members={members} selfId="m1" onClose={() => {}} />);
    expect(screen.queryByText('Alice')).toBeNull();
    await user.click(screen.getAllByRole('radio')[1] as HTMLElement);
    expect(screen.getByText('Alice')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Retirer Alice' })).toBeNull();
  });
});
