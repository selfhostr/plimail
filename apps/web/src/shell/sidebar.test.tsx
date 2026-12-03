import { screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { renderApp } from '../test/renderApp.tsx';
import { clampWidth, SIDEBAR_MAX, SIDEBAR_MIN } from './sidebar.ts';

beforeEach(() => localStorage.clear());
afterEach(() => localStorage.clear());

const aside = () => document.querySelector('aside') as HTMLElement;

describe('the left column', () => {
  it('keeps its width inside the bounds', () => {
    expect(clampWidth(10)).toBe(SIDEBAR_MIN);
    expect(clampWidth(9000)).toBe(SIDEBAR_MAX);
    expect(clampWidth(301.4)).toBe(301);
  });

  it('folds to icons with its button, and remembers it', async () => {
    const user = userEvent.setup();
    await renderApp('/settings/general');
    expect(aside().hasAttribute('data-compact')).toBe(false);
    await user.click(screen.getByRole('button', { name: /^Replier la colonne de gauche/ }));
    await waitFor(() => expect(aside().hasAttribute('data-compact')).toBe(true));
    expect(localStorage.getItem('plimail.sidebar.compact')).toBe('1');
    expect(screen.queryByRole('separator', { name: 'Largeur de la colonne de gauche' })).toBeNull();
  });

  it('is resized with the keyboard on its handle, and remembers the width', async () => {
    const user = userEvent.setup();
    await renderApp('/settings/general');
    const handle = screen.getByRole('separator', { name: 'Largeur de la colonne de gauche' });
    handle.focus();
    await user.keyboard('{ArrowRight}');
    expect(handle.getAttribute('aria-valuenow')).toBe('276');
    expect(aside().style.width).toBe('276px');
    expect(localStorage.getItem('plimail.sidebar.width')).toBe('276');
  });

  it('opens folded when it was left folded', async () => {
    localStorage.setItem('plimail.sidebar.compact', '1');
    await renderApp('/settings/general');
    expect(aside().hasAttribute('data-compact')).toBe(true);
  });
});
