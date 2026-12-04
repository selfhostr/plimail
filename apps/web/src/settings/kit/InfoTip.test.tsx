import { render, screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { InfoLabel } from './InfoTip.tsx';

const open = () => screen.queryByRole('note');

describe('InfoTip', () => {
  it('shows nothing without an explanation', () => {
    render(<InfoLabel label="Thème" />);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('opens on hover and closes when the pointer leaves', async () => {
    const user = userEvent.setup();
    render(<InfoLabel label="Images" info="Les bloquer protège votre vie privée." />);
    await user.hover(screen.getByRole('button', { name: 'Plus d’informations' }));
    expect(open()?.textContent).toBe('Les bloquer protège votre vie privée.');
    await user.unhover(screen.getByRole('button', { name: 'Plus d’informations' }));
    expect(open()).toBeNull();
  });

  it('opens from the keyboard and closes on Escape', async () => {
    const user = userEvent.setup();
    render(<InfoLabel label="Images" info="Explication" />);
    await user.tab();
    expect(open()?.textContent).toBe('Explication');
    await user.keyboard('{Escape}');
    expect(open()).toBeNull();
  });

  it('stays open after a click, and a second click closes it', async () => {
    const user = userEvent.setup();
    render(<InfoLabel label="Images" info="Explication" />);
    const button = screen.getByRole('button', { name: 'Plus d’informations' });
    await user.click(button);
    await user.unhover(button);
    expect(open()).not.toBeNull();
    expect(button.getAttribute('aria-expanded')).toBe('true');
    await user.click(button);
    await user.unhover(button);
    // A click leaves the focus on the button; in a browser that is not focus-visible, so only the pin counts.
    await user.click(document.body);
    await waitFor(() => expect(open()).toBeNull());
  });
});
