import { screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { renderApp } from '../../test/renderApp.tsx';

describe('settings system, diagnostic report', () => {
  it('builds the report when asked, with the account names and no address', async () => {
    const user = userEvent.setup();
    await renderApp('/settings/about');
    await user.click(await screen.findByRole('button', { name: 'Générer le rapport' }));
    const box = (await screen.findByRole('textbox', {
      name: 'Rapport de diagnostic',
    })) as HTMLTextAreaElement;
    await waitFor(() => expect(box.value).toContain('Rapport de diagnostic Plimail'));
    expect(box.value).toContain('Compte 1 :');
    expect(box.value).not.toMatch(/[\w.]+@[\w.]+\.\w+/);
    expect(screen.getByRole('button', { name: 'Copier le rapport' })).toBeTruthy();
  });
});
