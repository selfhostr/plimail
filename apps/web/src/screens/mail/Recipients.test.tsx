import { render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { Recipients } from './ReadingPane.tsx';

describe('the recipients line of the reading header', () => {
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
});
