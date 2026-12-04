import { fireEvent, screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { renderApp } from '../test/renderApp.tsx';
import { initials, onColor } from './MailNav.tsx';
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

  it('has no fold button: the edge handle folds and unfolds it', async () => {
    const user = userEvent.setup();
    await renderApp('/settings/general');
    expect(screen.queryByRole('button', { name: /colonne de gauche/ })).toBeNull();
    const handle = screen.getByRole('separator', { name: 'Largeur de la colonne de gauche' });
    handle.focus();
    // Down to the minimum width, then one more step folds it.
    for (let i = 0; i < 6; i++) await user.keyboard('{ArrowLeft}');
    await waitFor(() => expect(aside().hasAttribute('data-compact')).toBe(true));
    expect(localStorage.getItem('plimail.sidebar.compact')).toBe('1');
    // The handle stays so it can be pulled out again.
    expect(screen.getByRole('separator', { name: 'Largeur de la colonne de gauche' })).toBeTruthy();
    await user.keyboard('{ArrowRight}');
    await waitFor(() => expect(aside().hasAttribute('data-compact')).toBe(false));
  });

  it('folds when its edge is dragged under the snap width, and unfolds when dragged back', async () => {
    await renderApp('/settings/general');
    const handle = screen.getByRole('separator', { name: 'Largeur de la colonne de gauche' });
    const move = (x: number) => window.dispatchEvent(new MouseEvent('pointermove', { clientX: x }));
    fireEvent.pointerDown(handle, { clientX: 260 });
    move(100);
    await waitFor(() => expect(aside().hasAttribute('data-compact')).toBe(true));
    move(300);
    await waitFor(() => expect(aside().hasAttribute('data-compact')).toBe(false));
    expect(aside().style.width).toBe('300px');
    window.dispatchEvent(new MouseEvent('pointerup'));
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

  it('folded, shows a chip per mailbox that goes to its inbox, and Écrire still opens', async () => {
    localStorage.setItem('plimail.sidebar.compact', '1');
    const user = userEvent.setup();
    await renderApp('/mail');
    expect(await screen.findByRole('link', { name: /^Toutes les boîtes/ })).toBeTruthy();
    const perso = await screen.findByRole('link', { name: /^Perso/ });
    expect(perso.querySelector('[aria-hidden]')?.textContent).toBe('PE');
    expect(perso.getAttribute('href')).toMatch(/^\/mail\/[^/]+\/INBOX$/i);
    expect(perso.textContent).not.toContain('~');
    await user.click(screen.getByRole('button', { name: 'Écrire' }));
    expect(await screen.findByRole('region', { name: 'Nouveau message' })).toBeTruthy();
  });

  it('names a chip with two letters and a readable colour', () => {
    expect(initials('selfhostr')).toBe('SE');
    expect(initials('  é')).toBe('É');
    expect(onColor('#ffffff')).toBe('#07080a');
    expect(onColor('#10204a')).toBe('#ffffff');
    // Mid blues and reds that a luminance cut-off sent to white (contrast 3.2) now read black (AA).
    expect(onColor('#4f8cff')).toBe('#07080a');
    expect(onColor('#e06340')).toBe('#07080a');
  });
});
