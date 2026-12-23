import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render as baseRender, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { type ReactElement, useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { ChatMember } from './api.ts';
import { matchPeople, PeoplePicker } from './PeoplePicker.tsx';

// The avatars read the photos and presence of the chat: they need a query client.
const render = (ui: ReactElement) =>
  baseRender(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      {ui}
    </QueryClientProvider>,
  );

const person = (id: string, username: string, displayName: string | null): ChatMember => ({
  id,
  username,
  displayName,
  role: 'member',
  online: false,
});
const members = [
  person('1', 'noe', 'Noé Lauper'),
  person('2', 'theo', 'Théo Rossier'),
  person('3', 'claire', 'Claire Dubois'),
];

function Multi({ onValue }: { onValue?: (ids: string[]) => void }) {
  const [value, setValue] = useState<string[]>(['1']);
  return (
    <PeoplePicker
      mode="multi"
      members={members}
      selfId="1"
      label="Membres"
      value={value}
      onChange={(ids) => {
        setValue(ids);
        onValue?.(ids);
      }}
    />
  );
}

describe('matchPeople', () => {
  it('matches the name or the username, case-insensitively', () => {
    expect(matchPeople(members, 'ROSS').map((m) => m.id)).toEqual(['2']);
    expect(matchPeople(members, 'claire').map((m) => m.id)).toEqual(['3']);
    expect(matchPeople(members, '  ').length).toBe(3);
  });
});

describe('PeoplePicker, several people', () => {
  it('shows the chosen people as chips and suggests the others only', async () => {
    const user = userEvent.setup();
    render(<Multi />);
    expect(screen.getByText('Noé Lauper (vous)')).toBeTruthy();
    await user.click(screen.getByRole('combobox', { name: 'Membres' }));
    const options = screen.getAllByRole('option').map((o) => o.textContent);
    expect(options).toEqual(['TRThéo Rossier@theo', 'CDClaire Dubois@claire']);
  });

  it('moves with the arrows, picks with Enter and removes with × and Backspace', async () => {
    const user = userEvent.setup();
    const seen = vi.fn();
    render(<Multi onValue={seen} />);
    const field = screen.getByRole('combobox', { name: 'Membres' });
    await user.click(field);
    await user.keyboard('{ArrowDown}{Enter}');
    expect(seen).toHaveBeenLastCalledWith(['1', '3']);
    expect(screen.getByText('Claire Dubois')).toBeTruthy();
    await user.type(field, 'th{Enter}');
    expect(seen).toHaveBeenLastCalledWith(['1', '3', '2']);
    await user.click(screen.getByRole('button', { name: 'Retirer Théo Rossier' }));
    expect(seen).toHaveBeenLastCalledWith(['1', '3']);
    await user.click(field);
    await user.keyboard('{Backspace}');
    expect(seen).toHaveBeenLastCalledWith(['1']);
  });

  it('keeps the locked ones: no ×, and Backspace passes over them', async () => {
    const user = userEvent.setup();
    const seen = vi.fn();
    render(
      <PeoplePicker
        mode="multi"
        members={members}
        selfId="2"
        label="Membres"
        value={['2', '1']}
        locked={['1']}
        onChange={seen}
      />,
    );
    expect(screen.queryByRole('button', { name: 'Retirer Noé Lauper' })).toBeNull();
    expect(screen.getAllByRole('img', { name: 'Administrateur, toujours membre' })).toHaveLength(1);
    await user.click(screen.getByRole('combobox', { name: 'Membres' }));
    await user.keyboard('{Backspace}');
    expect(seen).toHaveBeenLastCalledWith(['1']);
    seen.mockClear();
    await user.click(screen.getByRole('button', { name: 'Retirer Théo Rossier' }));
    expect(seen).toHaveBeenLastCalledWith(['1']);
  });

  it('closes the list on Escape without letting the dialog behind it close', async () => {
    const user = userEvent.setup();
    const outer = vi.fn();
    render(
      // biome-ignore lint/a11y/noStaticElementInteractions: stands for the dialog that listens for Escape
      <div onKeyDown={(e) => e.key === 'Escape' && outer()}>
        <Multi />
      </div>,
    );
    await user.click(screen.getByRole('combobox', { name: 'Membres' }));
    expect(screen.getByRole('listbox')).toBeTruthy();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(outer).not.toHaveBeenCalled();
  });
});

describe('PeoplePicker, one person', () => {
  it('lists everyone and picks on click or Enter', async () => {
    const user = userEvent.setup();
    const onPick = vi.fn();
    render(<PeoplePicker mode="single" members={members} selfId="1" label="Rechercher" onPick={onPick} />);
    expect(screen.getAllByRole('option')).toHaveLength(3);
    await user.type(screen.getByRole('combobox', { name: 'Rechercher' }), 'clai{Enter}');
    expect(onPick).toHaveBeenCalledWith('3');
    await user.clear(screen.getByRole('combobox', { name: 'Rechercher' }));
    await user.click(screen.getByRole('option', { name: /Théo/ }));
    expect(onPick).toHaveBeenLastCalledWith('2');
  });
});
