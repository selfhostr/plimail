import { render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Recipients } from './ReadingPane.tsx';

const people = [
  { label: 'Alice', email: 'alice@a.test' },
  { label: 'bob@b.test', email: 'bob@b.test' },
  { label: 'Carol', email: 'carol@c.test' },
];

describe('the recipients line of the reading header', () => {
  afterEach(() => vi.restoreAllMocks());

  it('shows the first address and counts the others, everyone appearing on click', async () => {
    render(<Recipients to={['alice@a.test', 'bob@b.test', 'carol@c.test']} count={1} />);
    expect(screen.getByText('alice@a.test')).toBeTruthy();
    expect(screen.getByText('+2')).toBeTruthy();
    expect(screen.queryByText('alice@a.test, bob@b.test, carol@c.test')).toBeNull();
    await userEvent.click(screen.getByRole('button'));
    expect(await screen.findByRole('tooltip')).toHaveProperty(
      'textContent',
      'alice@a.test, bob@b.test, carol@c.test',
    );
  });

  it('has no count for a single recipient', () => {
    render(<Recipients to={['alice@a.test']} count={3} />);
    expect(screen.queryByText(/^\+/)).toBeNull();
    expect(screen.getByText('3 messages')).toBeTruthy();
  });

  it('copies the address of a recipient from its menu, and says so', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    render(<Recipients to={people.map((p) => p.label)} people={people} count={1} />);
    const first = screen.getByRole('button', { name: /Alice/ });
    expect(first.getAttribute('title')).toBe('alice@a.test');
    await userEvent.click(first);
    await userEvent.click(await screen.findByRole('menuitem', { name: "Copier l'adresse" }));
    expect(writeText).toHaveBeenCalledWith('alice@a.test');
  });

  it('lists everyone from the +N button, each with its own menu', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    render(<Recipients to={people.map((p) => p.label)} people={people} count={1} />);
    await userEvent.click(screen.getByRole('button', { name: '+2' }));
    const dialog = await screen.findByRole('dialog', { name: 'Tous les destinataires' });
    expect(dialog.textContent).toContain('Carol <carol@c.test>');
    await userEvent.click(screen.getByRole('button', { name: /Carol/ }));
    await userEvent.click(await screen.findByRole('menuitem', { name: "Copier l'adresse" }));
    expect(writeText).toHaveBeenCalledWith('carol@c.test');
  });
});
