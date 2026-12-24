import { screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { beforeEach, describe, expect, it } from 'vitest';
import * as fx from '../../mocks/fixtures.ts';
import { server } from '../../mocks/server.ts';
import { autoreplyHandlers, autoreplySaves, resetAutoreplyMocks } from '../../mocks/settings/autoreply.ts';
import { openManaged } from '../../test/dialogs.ts';
import { renderApp } from '../../test/renderApp.tsx';

beforeEach(() => {
  server.use(...autoreplyHandlers);
  resetAutoreplyMocks();
});

async function open() {
  const user = userEvent.setup();
  await renderApp('/settings/autoreply');
  // The first account answers: « Modifier » is there.
  const group = await openManaged(user, 'Réponse automatique', 'Modifier');
  await within(group).findByRole('textbox', { name: 'Message' });
  return { user, group };
}

describe('Réponse automatique', () => {
  it('shows the reply of the first account, what few change behind « Avancé »', async () => {
    const { user, group } = await open();
    expect(within(group).getByRole('switch', { name: 'Réponse automatique' })).toHaveProperty(
      'checked',
      true,
    );
    expect(within(group).getByRole('textbox', { name: 'Objet' })).toHaveProperty(
      'value',
      'Absent jusqu’au 4 janvier',
    );
    expect(within(group).queryByRole('combobox', { name: 'Fuseau horaire' })).toBeNull();
    await user.click(within(group).getByRole('button', { name: 'Avancé' }));
    expect(within(group).getByRole('combobox', { name: 'Fuseau horaire' })).toHaveProperty(
      'value',
      'Europe/Zurich',
    );
    expect(within(group).getByRole('spinbutton', { name: /Jours avant de répondre encore/ })).toHaveProperty(
      'value',
      '5',
    );
  });

  it('turns on the reply of another account and saves every field', async () => {
    const { user, group } = await open();
    const second = fx.accounts[1];
    await user.selectOptions(
      within(group).getByRole('combobox', { name: 'Compte de la réponse automatique' }),
      second?.id ?? '',
    );
    await waitFor(() =>
      expect(within(group).getByRole('switch', { name: 'Réponse automatique' })).toHaveProperty(
        'checked',
        false,
      ),
    );
    // Off, it is its switch and nothing else.
    expect(within(group).queryByRole('textbox')).toBeNull();
    expect(within(group).queryByRole('button', { name: 'Enregistrer' })).toBeNull();
    await user.click(within(group).getByRole('switch', { name: 'Réponse automatique' }));
    await user.click(within(group).getByRole('radio', { name: 'Reprendre l’objet reçu' }));
    expect(within(group).queryByRole('textbox', { name: 'Objet' })).toBeNull();
    await user.type(within(group).getByRole('textbox', { name: 'Message' }), 'Absent.');
    await user.click(within(group).getByRole('button', { name: 'Avancé' }));
    await user.type(within(group).getByRole('textbox', { name: /Version HTML/ }), '<p>Absent.</p>');
    const days = within(group).getByRole('spinbutton', { name: /Jours avant de répondre encore/ });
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
  });

  it('checks the form before sending', async () => {
    const { user, group } = await open();
    const body = within(group).getByRole('textbox', { name: 'Message' });
    await user.clear(body);
    await user.click(within(group).getByRole('button', { name: 'Enregistrer' }));
    expect(within(group).getByRole('alert').textContent).toContain('Écrivez le message');
    await user.type(body, 'Absent.');
    await user.click(within(group).getByRole('button', { name: 'Avancé' }));
    const days = within(group).getByRole('spinbutton', { name: /Jours avant de répondre encore/ });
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

  it('is turned off by its switch, then saved with what was written kept', async () => {
    const { user, group } = await open();
    await user.click(within(group).getByRole('switch', { name: 'Réponse automatique' }));
    expect(within(group).queryByRole('textbox', { name: 'Message' })).toBeNull();
    await user.click(within(group).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(autoreplySaves).toHaveLength(1));
    expect(autoreplySaves[0]?.body).toMatchObject({ enabled: false, subject: 'Absent jusqu’au 4 janvier' });
  });

  it('is one switch in the page: off, it stops the reply and keeps what was written', async () => {
    const user = userEvent.setup();
    await renderApp('/settings/autoreply');
    const toggle = await screen.findByRole('switch', { name: 'Réponse automatique' });
    await waitFor(() => expect(toggle).toHaveProperty('checked', true));
    await user.click(toggle);
    await waitFor(() => expect(autoreplySaves).toHaveLength(1));
    expect(autoreplySaves[0]).toMatchObject({
      accountId: fx.accounts[0]?.id,
      body: { enabled: false, subject: 'Absent jusqu’au 4 janvier' },
    });
    await waitFor(() => expect(toggle).toHaveProperty('checked', false));
    expect(screen.queryByRole('button', { name: 'Modifier : Réponse automatique' })).toBeNull();
    // On again: the reply to read and save, not on before that.
    await user.click(toggle);
    const dialog = await screen.findByRole('dialog', { name: 'Réponse automatique' });
    expect(await within(dialog).findByRole('switch', { name: 'Réponse automatique' })).toHaveProperty(
      'checked',
      true,
    );
    expect(autoreplySaves).toHaveLength(1);
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(autoreplySaves[1]?.body).toMatchObject({ enabled: true }));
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
    await renderApp('/settings/autoreply');
    const group = await screen.findByRole('region', { name: 'Tri et réponse automatiques' });
    expect(
      await within(group).findAllByText(/reste active jusqu'à ce que Plimail y parvienne/),
    ).not.toHaveLength(0);
  });
});
