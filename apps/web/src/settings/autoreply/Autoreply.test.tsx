import { screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { beforeEach, describe, expect, it } from 'vitest';
import * as fx from '../../mocks/fixtures.ts';
import { server } from '../../mocks/server.ts';
import { autoreplyHandlers, autoreplySaves, resetAutoreplyMocks } from '../../mocks/settings/autoreply.ts';
import { renderApp } from '../../test/renderApp.tsx';

beforeEach(() => {
  server.use(...autoreplyHandlers);
  resetAutoreplyMocks();
});

async function open() {
  const user = userEvent.setup();
  await renderApp('/settings/autoreply');
  const group = await screen.findByRole('region', { name: 'Réponse automatique' });
  await within(group).findByRole('textbox', { name: 'Message' });
  return { user, group };
}

describe('Répondeur', () => {
  it('shows the reply of the first account, and where it runs', async () => {
    const { group } = await open();
    expect(screen.getByRole('heading', { level: 1, name: 'Courrier' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Répondeur' })).toBeTruthy();
    expect(within(group).getByRole('switch', { name: 'Répondeur activé' })).toHaveProperty('checked', true);
    expect(within(group).getByText('Actif sur le serveur de messagerie')).toBeTruthy();
    expect(within(group).getByRole('textbox', { name: 'Objet' })).toHaveProperty(
      'value',
      'Absent jusqu’au 4 janvier',
    );
    expect(within(group).getByRole('combobox', { name: 'Fuseau horaire' })).toHaveProperty(
      'value',
      'Europe/Zurich',
    );
    expect(within(group).getByRole('spinbutton', { name: /Jours entre deux réponses/ })).toHaveProperty(
      'value',
      '5',
    );
  });

  it('turns on the reply of another account and saves every field', async () => {
    const { user, group } = await open();
    const second = fx.accounts[1];
    await user.selectOptions(
      within(group).getByRole('combobox', { name: 'Compte du répondeur' }),
      second?.id ?? '',
    );
    await waitFor(() =>
      expect(within(group).getByRole('switch', { name: 'Répondeur activé' })).toHaveProperty(
        'checked',
        false,
      ),
    );
    await user.click(within(group).getByRole('switch', { name: 'Répondeur activé' }));
    await user.click(within(group).getByRole('radio', { name: 'Re : objet reçu' }));
    expect(within(group).queryByRole('textbox', { name: 'Objet' })).toBeNull();
    await user.type(within(group).getByRole('textbox', { name: 'Message' }), 'Absent.');
    await user.type(within(group).getByRole('textbox', { name: /Version HTML/ }), '<p>Absent.</p>');
    const days = within(group).getByRole('spinbutton', { name: /Jours entre deux réponses/ });
    await user.clear(days);
    await user.type(days, '3');
    await user.selectOptions(within(group).getByRole('combobox', { name: 'Qui répond' }), 'plimail');
    await user.click(within(group).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(autoreplySaves).toHaveLength(1));
    expect(autoreplySaves[0]).toMatchObject({
      accountId: second?.id,
      body: {
        enabled: true,
        subjectMode: 'reply',
        bodyText: 'Absent.',
        bodyHtml: '<p>Absent.</p>',
        intervalDays: 3,
        mode: 'plimail',
        startDate: null,
        endDate: null,
      },
    });
    expect(await within(group).findByText('Actif, envoyé par Plimail')).toBeTruthy();
  });

  it('checks the form before sending', async () => {
    const { user, group } = await open();
    const body = within(group).getByRole('textbox', { name: 'Message' });
    await user.clear(body);
    await user.click(within(group).getByRole('button', { name: 'Enregistrer' }));
    expect(within(group).getByRole('alert').textContent).toContain('Écrivez le message');
    await user.type(body, 'Absent.');
    const days = within(group).getByRole('spinbutton', { name: /Jours entre deux réponses/ });
    await user.clear(days);
    await user.type(days, '45');
    await user.click(within(group).getByRole('button', { name: 'Enregistrer' }));
    expect(within(group).getByRole('alert').textContent).toContain('de 1 à 30');
    expect(autoreplySaves).toEqual([]);
  });

  it('says why the server did not take it, and explains a server that cannot be changed', async () => {
    server.use(
      http.put('*/api/autoreply/:accountId', () =>
        HttpResponse.json({ error: 'x', code: 'sieve_unavailable' }, { status: 502 }),
      ),
    );
    const { user, group } = await open();
    await user.click(within(group).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() =>
      expect(within(group).getByRole('alert').textContent).toContain('sa réponse actuelle reste active'),
    );
  });

  it('says when the reply is off here but the server could not be changed yet', async () => {
    server.use(
      http.get('*/api/autoreply/:accountId', ({ params }) =>
        HttpResponse.json({
          accountId: String(params.accountId),
          enabled: false,
          startDate: null,
          endDate: null,
          timeZone: 'UTC',
          subjectMode: 'custom',
          subject: 'Away',
          bodyText: 'Away.',
          bodyHtml: null,
          intervalDays: 7,
          mode: 'auto',
          engine: 'sieve',
          engineReason: 'unavailable',
          updatedAt: '2026-12-03T10:00:00.000Z',
          sievePending: true,
        }),
      ),
    );
    const { group } = await open();
    expect(within(group).getByText(/reste active jusqu'à ce que Plimail y parvienne/)).toBeTruthy();
  });
});
