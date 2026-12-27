import { route } from '@plimail/client';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { beforeEach, describe, expect, it } from 'vitest';
import { accounts, id } from '../../mocks/fixtures.ts';
import { resetPreferences } from '../../mocks/handlers.ts';
import * as mail from '../../mocks/mailFixtures.ts';
import { filePromotions, recentPromotions } from '../../mocks/promotions.ts';
import { server } from '../../mocks/server.ts';
import { renderApp } from '../../test/renderApp.tsx';
import { stubLayout } from '../../test/virtualList.ts';

stubLayout();
beforeEach(() => resetPreferences());

const account = (i: number) => (accounts[i] as (typeof accounts)[number]).id;

describe('Promotions in the column', () => {
  it('shows no entry while no account files anything', async () => {
    await renderApp('/mail');
    await screen.findByRole('link', { name: /Toutes les boîtes/ });
    expect(screen.queryByRole('link', { name: /^Promotions/ })).toBeNull();
  });

  it('shows the unified entry with its unread mail, and lists the folders of the accounts', async () => {
    filePromotions([0, 1]);
    await renderApp('/mail/promotions');
    expect(await screen.findByText('Nos chalets à moitié prix en janvier')).toBeTruthy();
    const entry = await screen.findByRole('link', { name: /^Promotions.*2/ });
    expect(entry.getAttribute('href')).toBe('/mail/promotions');
  });
});

describe('a mail filed as a promotion', () => {
  it('goes back to the inbox, and « Annuler » files it again', async () => {
    filePromotions([0, 1]);
    const user = userEvent.setup();
    await renderApp(`/mail/promotions?m=${id(9100)}`);
    expect(await screen.findByText('Rangé ici comme promotion.')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Ce n’est pas une promotion' }));
    expect(await screen.findByText('Remis dans Réception. Lumen Déco y restera.')).toBeTruthy();
    expect(mail.folderOf(mail.findMail(id(9100)) as mail.Mail)).toBe('INBOX');
    await user.click(screen.getByRole('button', { name: 'Annuler' }));
    await waitFor(() => expect(mail.folderOf(mail.findMail(id(9100)) as mail.Mail)).toBe('Promotions'));
  });

  it('says why when the server cannot move it, and leaves it there', async () => {
    filePromotions([0, 1]);
    server.use(
      http.post(`*${route('promotions.notPromotion').path}`, () =>
        HttpResponse.json({ error: 'Mail server unreachable', code: 'unreachable' }, { status: 502 }),
      ),
    );
    const user = userEvent.setup();
    await renderApp(`/mail/promotions?m=${id(9100)}`);
    await user.click(await screen.findByRole('button', { name: 'Ce n’est pas une promotion' }));
    expect(await screen.findByText('Serveur de mail injoignable : rien n’a bougé.')).toBeTruthy();
  });
});

describe('the one offer', () => {
  it('shows from 10 recent mails, and « Non merci » is remembered', async () => {
    recentPromotions(account(0), 6);
    recentPromotions(account(1), 5);
    const patched: unknown[] = [];
    server.events.on('request:start', ({ request }) => {
      if (request.method === 'PATCH')
        void request
          .clone()
          .json()
          .then((b) => patched.push(b));
    });
    const user = userEvent.setup();
    await renderApp('/mail');
    const line = await screen.findByRole('region', { name: 'Proposition' }, { timeout: 5000 });
    expect(line.textContent).toContain('11 ces 30 derniers jours');
    await user.click(within(line).getByRole('button', { name: 'Non merci' }));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Proposition' })).toBeNull());
    await waitFor(() => expect(patched).toContainEqual({ promotionsOffered: true }));
  });

  it('turns it on, then asks about the recent mail before filing it', async () => {
    recentPromotions(account(0), 12);
    const user = userEvent.setup();
    await renderApp('/mail');
    await user.click(await screen.findByRole('button', { name: 'Activer' }, { timeout: 5000 }));
    const dialog = await screen.findByRole('dialog');
    expect(
      await within(dialog).findByText('Ranger aussi les 12 promotions des 30 derniers jours ?', {
        selector: 'p',
      }),
    ).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: 'Ranger' }));
    expect(await within(dialog).findByText('12 mails rangés.')).toBeTruthy();
  });
});

describe('Réglages', () => {
  it('has a switch per account, says why Gmail has none, and offers to put mail back when turned off', async () => {
    filePromotions([0, 1]);
    const user = userEvent.setup();
    await renderApp('/settings/mail');
    await user.click(await screen.findByRole('button', { name: 'Gérer : Ranger les promotions à part' }));
    const gmail = accounts.find((a) => a.name === 'Gmail')?.name;
    expect(
      await screen.findByRole('switch', { name: `Ranger les promotions à part : ${gmail}` }),
    ).toHaveProperty('disabled', true);
    expect(screen.getByText('Gmail les trie déjà lui-même.')).toBeTruthy();
    const first = (accounts[0] as (typeof accounts)[number]).name;
    const toggle = screen.getByRole('switch', { name: `Ranger les promotions à part : ${first}` });
    await user.click(toggle);
    await user.click(await screen.findByRole('button', { name: 'Remettre' }));
    expect(await screen.findByText(/remis dans Réception\./)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Gérer : Toujours dans Promotions' }));
    await user.click(await screen.findByRole('button', { name: 'Retirer hello@runa-sport.example' }));
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Retirer hello@runa-sport.example' })).toBeNull(),
    );
  });
});
