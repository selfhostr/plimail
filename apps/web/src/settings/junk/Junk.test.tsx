import { screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { junkCalls, junkSaves, resetJunkMocks, setJunkState } from '../../mocks/settings/junk.ts';
import { renderApp } from '../../test/renderApp.tsx';

beforeEach(() => resetJunkMocks());

async function open() {
  const user = userEvent.setup();
  await renderApp('/settings/junk');
  const group = await screen.findByRole('region', { name: 'Filtre automatique' });
  await within(group).findByRole('switch', { name: /Classer le courrier indésirable/ });
  return { user, group };
}

describe('Courrier indésirable', () => {
  it('is off by default and says it needs examples', async () => {
    const { group } = await open();
    expect(screen.getByRole('heading', { name: 'Courrier indésirable' })).toBeTruthy();
    expect(within(group).getByRole('switch', { name: /Classer le courrier indésirable/ })).toHaveProperty(
      'checked',
      false,
    );
    expect(within(group).getByRole('radio', { name: 'Équilibré (95 %)' })).toHaveProperty('checked', true);
    expect(within(group).getByText(/au moins 10 exemples/)).toBeTruthy();
  });

  it('turned on with nothing learned, learns from the folders', async () => {
    const { user, group } = await open();
    await user.click(within(group).getByRole('switch', { name: /Classer le courrier indésirable/ }));
    await waitFor(() => expect(junkCalls.learn).toBe(1));
    expect(junkSaves).toEqual([{ enabled: true }]);
    expect(await within(group).findByText(/42 messages indésirables et 120 messages voulus/)).toBeTruthy();
    expect(within(group).getByText('Actif')).toBeTruthy();
  });

  it('saves the threshold, and does not learn again once it has examples', async () => {
    setJunkState({
      enabled: true,
      model: { spamExamples: 30, hamExamples: 40, minExamples: 10, learned: true, lastLearnedAt: null },
    });
    const { user, group } = await open();
    await user.click(within(group).getByRole('radio', { name: 'Très prudent (99 %)' }));
    await waitFor(() => expect(junkSaves).toEqual([{ threshold: 0.99 }]));
    expect(junkCalls.learn).toBe(0);
    expect(within(group).queryByText(/au moins 10 exemples/)).toBeNull();
  });

  it('forgets after asking', async () => {
    setJunkState({
      model: { spamExamples: 30, hamExamples: 40, minExamples: 10, learned: true, lastLearnedAt: null },
    });
    const { user, group } = await open();
    await user.click(within(group).getByRole('button', { name: 'Tout oublier' }));
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: 'Tout oublier' }));
    expect(await within(group).findByText(/0 message indésirable et 0 message voulu/)).toBeTruthy();
  });

  it('lists what the filter moved, and what the user put back', async () => {
    await open();
    const journal = await screen.findByRole('list', { name: 'Messages classés automatiquement' });
    expect(within(journal).getByText('Bonus crypto exclusif')).toBeTruthy();
    expect(within(journal).getByText('Déplacé dans Indésirables')).toBeTruthy();
    expect(within(journal).getByText('Remis en boîte de réception')).toBeTruthy();
  });
});
