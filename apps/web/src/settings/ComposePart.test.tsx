import { screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { preferencePatches, resetPreferences } from '../mocks/handlers.ts';
import { renderApp } from '../test/renderApp.tsx';

beforeEach(() => {
  resetPreferences();
});

describe('Courrier › Rédaction', () => {
  it('writes the font, the size, the colour and the plain-text switch, and previews them', async () => {
    const user = userEvent.setup();
    await renderApp('/settings/mail#compose');
    await screen.findByRole('heading', { name: 'Rédaction' });
    const font = screen.getByRole('combobox', { name: 'Police' }) as HTMLSelectElement;
    expect(font.value).toBe('');
    expect([...font.options].map((o) => o.textContent)).toEqual([
      'Par défaut du client',
      'Arial',
      'Helvetica',
      'Verdana',
      'Georgia',
      'Times New Roman',
      'Courier New',
      'Tahoma',
      'Trebuchet MS',
    ]);
    await user.selectOptions(font, "'Times New Roman', Times, serif");
    await user.selectOptions(screen.getByRole('combobox', { name: 'Taille' }), '14px');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Couleur du texte' }), '#1a73e8');
    await user.click(screen.getByRole('switch', { name: 'Envoyer en texte brut' }));
    await waitFor(() => expect(preferencePatches).toHaveLength(4));
    expect(preferencePatches).toEqual([
      { composeFontFamily: "'Times New Roman', Times, serif" },
      { composeFontSize: '14px' },
      { composeFontColor: '#1a73e8' },
      { plaintextEmail: true },
    ]);
    const preview = screen.getByTestId('compose-preview');
    expect(preview.style.fontFamily).toContain('Times New Roman');
    expect(preview.style.fontSize).toBe('14px');
    expect(preview.style.color).toBe('rgb(26, 115, 232)');
  });
});
