// The Newsletters page against the MSW senders: the three sections, the one question, the old mails, a prepared mail
// that leaves from the address that receives it, « C'est fait », « Bloquer », and the empty and error states.
import { screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { accounts } from '../../mocks/fixtures.ts';
import { resetNewsletters, senders } from '../../mocks/newsletters.ts';
import { server } from '../../mocks/server.ts';
import { renderApp } from '../../test/renderApp.tsx';
import { useCompose } from '../compose/store.ts';
import { flushHeld } from '../mail/undo.ts';
import { rate } from './model.ts';

let calls: string[] = [];

beforeEach(() => {
  resetNewsletters();
  calls = [];
  server.events.on('request:start', ({ request }) => {
    const u = new URL(request.url);
    calls.push(`${request.method} ${u.pathname}${u.search}`);
  });
});
afterEach(() => {
  server.events.removeAllListeners();
  vi.restoreAllMocks();
});

const section = (name: string) => screen.findByRole('region', { name });
const asked = () => calls.filter((c) => c.startsWith('POST /api/mail/messages/'));

async function open() {
  await renderApp('/mail/newsletters');
  await screen.findByRole('heading', { name: 'Abonnements' });
  return userEvent.setup();
}

describe('newsletters', () => {
  it('shows each sender in its section and asks nothing of anybody', async () => {
    await open();
    const watch = await section('À regarder');
    expect(within(watch).getByText('Écrit encore, 12 jours après votre demande')).toBeTruthy();
    expect(within(watch).getByText('Page ouverte hier : le désabonnement se termine chez eux')).toBeTruthy();
    expect(within(watch).queryByRole('button', { name: 'Se désabonner, Bonus Royal' })).toBeNull();
    expect(within(await section('Abonnements')).getByText('1 lu sur 52')).toBeTruthy();
    expect(within(await section('Désabonnés')).getByText('✓ Désabonné aujourd’hui')).toBeTruthy();
    expect(asked()).toEqual([]);
  });

  it('says how often a sender writes', () => {
    expect([90, 52, 38, 6, 3, 1].map(rate)).toEqual([
      '1 par jour',
      '4 par semaine',
      '3 par semaine',
      '2 par mois',
      '1 par mois',
      '1 par mois',
    ]);
  });

  it('asks one question, keeps the old mails by default, and moves them only when asked', async () => {
    const user = await open();
    await user.click(screen.getByRole('button', { name: 'Se désabonner, Lumen Déco' }));
    let dialog = await screen.findByRole('dialog', { name: 'Se désabonner de Lumen Déco ?' });
    const choice = () => within(dialog).getByRole('combobox', { name: 'Ses 52 anciens mails' });
    expect((choice() as HTMLSelectElement).value).toBe('keep');
    expect(asked()).toEqual([]);
    await user.click(within(dialog).getByRole('button', { name: 'Se désabonner' }));
    await waitFor(async () =>
      expect(within(await section('Désabonnés')).getByText('Lumen Déco')).toBeTruthy(),
    );
    expect(calls.some((c) => c.includes('newsletters/messages'))).toBe(false);

    await user.click(screen.getByRole('button', { name: 'Se désabonner, Vélo Passion' }));
    dialog = await screen.findByRole('dialog', { name: 'Se désabonner de Vélo Passion ?' });
    expect(within(dialog).getByText(/n’a pas pu être vérifiée/)).toBeTruthy();
    await user.selectOptions(within(dialog).getByRole('combobox'), 'trash');
    await user.click(within(dialog).getByRole('button', { name: 'Se désabonner' }));
    await screen.findByText('Anciens mails mis à la corbeille');
    // Held behind « Annuler »: nothing moved yet.
    expect(calls).not.toContain('POST /api/mail/messages/bulk-delete');
    flushHeld();
    await waitFor(() => expect(calls).toContain('POST /api/mail/messages/bulk-delete'));
  });

  it('prepares the mail from the address that receives the newsletter, not from the default one', async () => {
    const receiving = accounts[1] as (typeof accounts)[number];
    const gazette = senders.find((x) => x.name === 'La Gazette du Lac');
    if (gazette) Object.assign(gazette, { accountId: receiving.id, recipients: [receiving.email_address] });
    const user = await open();
    await user.click(screen.getByRole('button', { name: 'Se désabonner, La Gazette du Lac' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Se désabonner' }));
    await waitFor(() => expect(useCompose.getState().sessions).toHaveLength(1));
    const prefill = useCompose.getState().sessions[0]?.prefill;
    expect(prefill?.from).toBe(`account:${receiving.id}`);
    expect(prefill?.to?.map((r) => r.email)).toEqual(['leave@gazette-lac.example']);
    useCompose.setState({ sessions: [] });
  });

  it('opens a page only after showing its site, and waits for « C’est fait »', async () => {
    const opened = vi.spyOn(window, 'open').mockReturnValue(null);
    const user = await open();
    await user.click(screen.getByRole('button', { name: 'Se désabonner, Runa Sport' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/La page de runa-sport\.example/)).toBeTruthy();
    expect(opened).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole('button', { name: 'Se désabonner' }));
    await waitFor(() =>
      expect(opened).toHaveBeenCalledWith(
        'https://runa-sport.example/leave',
        '_blank',
        'noopener,noreferrer',
      ),
    );
    await user.click(await screen.findByRole('button', { name: 'C’est fait, Runa Sport' }));
    await waitFor(async () =>
      expect(within(await section('Désabonnés')).getByText('Runa Sport')).toBeTruthy(),
    );
  });

  it('blocks after asking', async () => {
    const user = await open();
    await user.click(screen.getByRole('button', { name: 'Bloquer, Bonus Royal' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Bloquer Bonus Royal ?' });
    expect(calls).not.toContain('POST /api/block-list');
    await user.click(within(dialog).getByRole('button', { name: 'Bloquer' }));
    await waitFor(() => expect(calls).toContain('POST /api/block-list'));
  });

  it('finds a sender, and says when there is none or the list fails', async () => {
    const user = await open();
    await user.type(screen.getByRole('searchbox', { name: 'Rechercher un expéditeur' }), 'gazette');
    expect(screen.queryByText('Lumen Déco')).toBeNull();
    expect(screen.getByText('La Gazette du Lac')).toBeTruthy();
  });

  it('shows the empty page', async () => {
    server.use(
      http.get('*/api/mail/newsletters', () => HttpResponse.json({ senders: [], truncated: false })),
    );
    await renderApp('/mail/newsletters');
    expect(await screen.findByText('Aucune newsletter')).toBeTruthy();
  });

  it('shows the error with a way to try again', async () => {
    server.use(http.get('*/api/mail/newsletters', () => new HttpResponse(null, { status: 500 })));
    await renderApp('/mail/newsletters');
    expect(await screen.findByText('La liste n’a pas pu être chargée.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Réessayer' })).toBeTruthy();
  });
});
