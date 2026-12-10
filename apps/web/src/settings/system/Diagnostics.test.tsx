import { screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { describe, expect, it } from 'vitest';
import { server } from '../../mocks/server.ts';
import { renderApp } from '../../test/renderApp.tsx';

const generate = async () => {
  const user = userEvent.setup();
  await renderApp('/settings/about');
  await user.click(await screen.findByRole('button', { name: 'Générer le rapport' }));
  const box = (await screen.findByRole('textbox', {
    name: 'Rapport de diagnostic',
  })) as HTMLTextAreaElement;
  await waitFor(() => expect(box.value).toContain('Rapport de diagnostic Plimail'));
  return box;
};

describe('settings system, diagnostic report', () => {
  it('builds the report with the server part, accounts by pseudonym and nothing that names one', async () => {
    const box = await generate();
    expect(box.value).toContain('== Serveur ==');
    expect(box.value).toContain('messages en cache');
    expect(box.value).toContain('Compte 1 : ');
    // account names, hosts and addresses of the mock accounts (mocks/fixtures.ts)
    for (const v of [
      'Perso',
      'selfhostr',
      'Gmail',
      'Proton',
      'Association',
      'Factures',
      'imap.example.test',
    ]) {
      expect(box.value, v).not.toContain(v);
    }
    expect(box.value).not.toMatch(/[\w.]+@[\w.]+\.\w+/);
    expect(box.value).not.toContain('partie serveur indisponible');
    expect(screen.getByRole('button', { name: 'Copier le rapport' })).toBeTruthy();
  });

  it('keeps the browser part and says the server part is unavailable when the call fails', async () => {
    server.use(
      http.post('*/api/diagnostics/report', () => HttpResponse.json({ error: 'x' }, { status: 500 })),
    );
    const box = await generate();
    expect(box.value).toContain('partie serveur indisponible');
    expect(box.value).toContain('Compte 1 : ');
    expect(box.value).toContain('Application web :');
  });
});
