import { applyEvent } from '@plimail/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setPushUp } from '../../app/push.ts';
import { syncStoreFor } from '../../app/sync.ts';
import * as fx from '../../mocks/fixtures.ts';
import { preferencePatches } from '../../mocks/handlers.ts';
import { server } from '../../mocks/server.ts';
import {
  accountCalls,
  accountsHandlers,
  filtersStuck,
  oauthOffered,
  resetAccountsMocks,
} from '../../mocks/settings/accounts.ts';
import { nestedDialog } from '../../test/dialogs.ts';
import { renderApp } from '../../test/renderApp.tsx';
import { OAuthResultNotice } from './oauth.tsx';
import { navigation, oauthStartHref } from './oauthParams.ts';

// This section's mock server answers before the app-wide one (which other screens share).
beforeEach(() => server.use(...accountsHandlers));

beforeEach(() => resetAccountsMocks());

async function open() {
  const user = userEvent.setup();
  await renderApp('/settings/accounts');
  const list = await screen.findByRole('list', { name: 'Comptes mail' });
  return { user, list };
}

async function pick(user: ReturnType<typeof userEvent.setup>, row: HTMLElement, name: string, item: string) {
  await user.click(within(row).getByRole('button', { name: `Plus d'actions : ${name}` }));
  await user.click(await screen.findByRole('menuitem', { name: item }));
}

const rowOf = (list: HTMLElement, name: string) => within(list).getByText(name).closest('li') as HTMLElement;
const calls = (r: string) => accountCalls.filter((c) => c.route === r);

/** « Ajouter un compte », then who hosts the mailbox: the dialog of the step that follows. */
async function choose(user: ReturnType<typeof userEvent.setup>, name: RegExp) {
  await user.click(screen.getByRole('button', { name: 'Ajouter un compte' }));
  const list = await screen.findByRole('list', { name: 'Type de compte' });
  await user.click(within(list).getByRole('button', { name }));
  await waitFor(() => expect(list.isConnected).toBe(false));
  return await screen.findByRole('dialog');
}

describe('mail accounts list', () => {
  it('shows the six accounts with their sync state', async () => {
    const { list } = await open();
    expect(within(list).getAllByRole('listitem')).toHaveLength(6);
    expect(within(rowOf(list, 'Perso')).getByText(/^Synchronisé /)).toBeTruthy();
    const proton = rowOf(list, 'Proton');
    expect(within(proton).getByText('Erreur de synchro')).toBeTruthy();
    // The engine's fixed reason, in French: never the server's own text.
    expect(
      within(proton).getByText(
        /^Dernière erreur \(.+\) : Le serveur a refusé la connexion : vérifiez le nom d'utilisateur et le mot de passe\.$/,
      ),
    ).toBeTruthy();
    expect(within(proton).getByText(/^Dernière synchronisation réussie : /)).toBeTruthy();
    expect(within(proton).queryByText(/Invalid credentials/)).toBeNull();
    expect(within(rowOf(list, 'Association')).getByText('Désactivé')).toBeTruthy();
  });

  it('shows the error of sync_status even without a stored error, and the old error line without sync_status', async () => {
    const [perso, second] = fx.accounts;
    if (!perso || !second) throw new Error('fixture');
    server.use(
      http.get('*/api/accounts', () =>
        HttpResponse.json([
          {
            ...perso,
            aliases: [],
            sync_status: {
              last_success_at: null,
              last_error_at: null,
              last_error_reason: 'tls',
              last_error_message: 'The secure connection failed: TLS certificate or protocol error.',
            },
          },
          {
            ...second,
            aliases: [],
            sync_error: 'Invalid credentials (Failure)',
            sync_error_code: 'auth_failed',
          },
        ]),
      ),
    );
    const { list } = await open();
    const row = rowOf(list, perso.name);
    expect(within(row).getByText('Erreur de synchro')).toBeTruthy();
    expect(
      within(row).getByText(
        'Dernière erreur : La connexion sécurisée a échoué : erreur de certificat ou de protocole TLS.',
      ),
    ).toBeTruthy();
    expect(within(row).getByText("Aucune synchronisation réussie pour l'instant")).toBeTruthy();
    expect(within(row).queryByText(/secure connection/)).toBeNull();
    // An older server without sync_status: the stored error, as before.
    const old = rowOf(list, second.name);
    expect(within(old).getByText(/refusé le nom d’utilisateur/).textContent).toMatch(/Identifiants refusés/);
  });

  describe('address verification', () => {
    type Check = { verified: boolean; verification: 'checking' | 'code' | null };
    const first = fx.accounts[0] as (typeof fx.accounts)[number];
    /** What the server says of the first account, and the codes it was asked for. */
    function serve(start: Check) {
      const state = { now: start, sends: 0, typed: [] as unknown[] };
      server.use(
        http.get('*/api/accounts', () =>
          HttpResponse.json(
            fx.accounts.map((acc, i) => ({
              ...acc,
              aliases: [],
              verified: true,
              ...(i === 0 ? state.now : {}),
            })),
          ),
        ),
        http.post('*/api/accounts/:id/verification', () => {
          state.sends++;
          state.now = { verified: false, verification: 'checking' };
          return HttpResponse.json({ sent: true, expires_at: '2027-01-01T00:00:00.000Z' });
        }),
        http.post('*/api/accounts/:id/verification/confirm', async ({ request }) => {
          state.typed.push(await request.json());
          state.now = { verified: true, verification: null };
          return HttpResponse.json({ verified: true });
        }),
      );
      return state;
    }
    async function show() {
      const user = userEvent.setup();
      const { queryClient } = await renderApp('/settings/accounts');
      const list = await screen.findByRole('list', { name: 'Comptes mail' });
      await within(list).findByText(first.name);
      const row = () => rowOf(screen.getByRole('list', { name: 'Comptes mail' }), first.name);
      const event = () => applyEvent(queryClient, { type: 'accounts_changed', kind: 'mail' });
      return { user, list, row, event, queryClient };
    }

    it('flags an unverified address in one short line, and says nothing of the others', async () => {
      serve({ verified: false, verification: null });
      const { list, row } = await show();
      expect(within(row()).getByText("Adresse non vérifiée : partage d'agendas désactivé.")).toBeTruthy();
      const other = rowOf(list, fx.accounts[1]?.name ?? '');
      expect(within(other).queryByText(/vérifié/i)).toBeNull();
    });

    it('verifies from the row menu with nothing to type, and shows each step live', async () => {
      const state = serve({ verified: false, verification: null });
      const { user, row, event } = await show();
      await pick(user, row(), first.name, "Vérifier l'adresse");
      expect(await within(row()).findByText('Vérification…')).toBeTruthy();
      expect(state.sends).toBe(1);
      expect(screen.queryByRole('dialog', { name: /^Vérifier / })).toBeNull();
      expect(screen.queryByLabelText('Code reçu')).toBeNull();
      expect(within(row()).queryByRole('button', { name: 'Saisir le code' })).toBeNull();
      state.now = { verified: true, verification: null };
      event();
      expect(await within(row()).findByText('Vérifié')).toBeTruthy();
      expect(within(row()).queryByText(/non vérifiée/)).toBeNull();
    });

    // The cause of "it does not verify by itself": each progress event of a first sync drew the page again, which
    // restarted the timer that asked whether the address was verified. It never went off.
    it('sees the address verified during a first sync, even without the socket', async () => {
      const state = serve({ verified: false, verification: 'checking' });
      const { row, queryClient } = await show();
      act(() => setPushUp(false));
      let synced = 0;
      const progress = setInterval(
        () =>
          act(() =>
            syncStoreFor(queryClient).dispatch({
              type: 'backfill_progress',
              accountId: first.id,
              synced: ++synced,
              total: 5000,
            }),
          ),
        1000,
      );
      try {
        state.now = { verified: true, verification: null };
        expect(await within(row()).findByText('Vérifié', {}, { timeout: 12_000 })).toBeTruthy();
        expect(synced).toBeGreaterThan(2);
      } finally {
        clearInterval(progress);
      }
    }, 30_000);

    it('takes the code only when the server did not find it', async () => {
      const state = serve({ verified: false, verification: 'checking' });
      const { user, row, event } = await show();
      expect(within(row()).queryByRole('button', { name: 'Saisir le code' })).toBeNull();
      state.now = { verified: false, verification: 'code' };
      event();
      await user.click(await within(row()).findByRole('button', { name: 'Saisir le code' }));
      const dialog = await screen.findByRole('dialog', { name: `Vérifier ${first.email_address}` });
      await user.type(within(dialog).getByLabelText('Code reçu'), '12345678');
      await user.click(within(dialog).getByRole('button', { name: 'Vérifier' }));
      await waitFor(() => expect(screen.queryByLabelText('Code reçu')).toBeNull());
      expect(state.typed).toEqual([{ code: '12345678' }]);
      expect(await within(row()).findByText('Vérifié')).toBeTruthy();
    });

    it('closes the code dialog when the late mail verified the address', async () => {
      const state = serve({ verified: false, verification: 'code' });
      const { user, row, event } = await show();
      await user.click(await within(row()).findByRole('button', { name: 'Saisir le code' }));
      await screen.findByLabelText('Code reçu');
      state.now = { verified: true, verification: null };
      event();
      await waitFor(() => expect(screen.queryByLabelText('Code reçu')).toBeNull());
    });

    it('says why no code could be sent', async () => {
      serve({ verified: false, verification: null });
      server.use(
        http.post('*/api/accounts/:id/verification', () =>
          HttpResponse.json({ error: 'x', code: 'system_email_unavailable' }, { status: 503 }),
        ),
      );
      const { user, row } = await show();
      await pick(user, row(), first.name, "Vérifier l'adresse");
      expect((await screen.findByRole('alert')).textContent).toMatch(/L'envoi de mails du serveur/);
    });
  });

  it('reconnects an account and shows the result', async () => {
    const { user, list } = await open();
    await pick(user, rowOf(list, 'Proton'), 'Proton', 'Reconnecter');
    expect(await screen.findByText('Proton : connecté.')).toBeTruthy();
    expect(calls('accounts.reconnect')[0]?.body).toBe('?wait=1');
    await waitFor(() => expect(within(rowOf(list, 'Proton')).queryByText('Erreur de synchro')).toBeNull());
  });

  it('disables and enables an account without asking', async () => {
    const { user, list } = await open();
    await pick(user, rowOf(list, 'Perso'), 'Perso', 'Désactiver');
    await waitFor(() => expect(within(rowOf(list, 'Perso')).getByText('Désactivé')).toBeTruthy());
    expect(calls('accounts.update')[0]?.body).toEqual({ enabled: false });
    await pick(user, rowOf(list, 'Perso'), 'Perso', 'Activer');
    await waitFor(() => expect(within(rowOf(list, 'Perso')).queryByText('Désactivé')).toBeNull());
  });
});

describe('delete an account', () => {
  it('names the account, says the mail stays on the server, and deletes on confirm', async () => {
    const { user, list } = await open();
    await pick(user, rowOf(list, 'Factures'), 'Factures', 'Supprimer');
    const dialog = await screen.findByRole('alertdialog', { name: 'Supprimer le compte Factures ?' });
    expect(within(dialog).getByText(/Votre courrier reste sur le serveur/)).toBeTruthy();
    expect(within(dialog).getByText(/factures@perso\.test/)).toBeTruthy();
    expect(calls('accounts.delete')).toHaveLength(0);
    await user.click(within(dialog).getByRole('button', { name: 'Supprimer le compte' }));
    await waitFor(() => expect(within(list).queryByText('Factures')).toBeNull());
    expect(calls('accounts.delete')).toHaveLength(1);
  });

  const STOP = /Arrêter aussi les filtres et la réponse d’absence/;

  it('offers to stop what Plimail runs on the mail server, ticked', async () => {
    const { user, list } = await open();
    await pick(user, rowOf(list, 'Perso'), 'Perso', 'Supprimer');
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByRole('checkbox', { name: STOP })).toHaveProperty('checked', true);
    await user.click(within(dialog).getByRole('button', { name: 'Supprimer le compte' }));
    await waitFor(() => expect(within(list).queryByText('Perso')).toBeNull());
    expect(calls('accounts.delete')[0]?.body).toEqual({ serverFilters: 'off' });
    expect(screen.queryByText(/n’ont pas pu être arrêtés/)).toBeNull();
  });

  it('leaves them when unticked', async () => {
    const { user, list } = await open();
    await pick(user, rowOf(list, 'Perso'), 'Perso', 'Supprimer');
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('checkbox', { name: STOP }));
    await user.click(within(dialog).getByRole('button', { name: 'Supprimer le compte' }));
    await waitFor(() => expect(within(list).queryByText('Perso')).toBeNull());
    expect(calls('accounts.delete')[0]?.body).toEqual({ serverFilters: null });
  });

  it('says when they could not be stopped: the account is deleted all the same', async () => {
    filtersStuck.on = true;
    const { user, list } = await open();
    await pick(user, rowOf(list, 'Perso'), 'Perso', 'Supprimer');
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: 'Supprimer le compte' }));
    expect(await screen.findByText(/n’ont pas pu être arrêtés sur le serveur de mail/)).toBeTruthy();
    expect(within(list).queryByText('Perso')).toBeNull();
  });

  it('offers nothing where the server runs nothing of Plimail', async () => {
    const { user, list } = await open();
    await pick(user, rowOf(list, 'Proton'), 'Proton', 'Supprimer');
    const dialog = await screen.findByRole('alertdialog');
    await waitFor(() => expect(within(dialog).queryByRole('checkbox')).toBeNull());
  });

  it('does nothing when cancelled', async () => {
    const { user, list } = await open();
    await pick(user, rowOf(list, 'Factures'), 'Factures', 'Supprimer');
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: 'Annuler' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(calls('accounts.delete')).toHaveLength(0);
    expect(within(list).getByText('Factures')).toBeTruthy();
  });
});

describe('JMAP accounts', () => {
  it('marks a JMAP account read-only with its explanation', async () => {
    server.use(
      http.get('*/api/accounts', () =>
        HttpResponse.json(
          fx.accounts.map((acc, i) => ({ ...acc, aliases: [], ...(i === 0 && { protocol: 'jmap' }) })),
        ),
      ),
    );
    const { list } = await open();
    const first = fx.accounts[0];
    const row = rowOf(list, first?.name ?? '');
    const badge = within(row).getByText('Lecture seule');
    expect(badge.getAttribute('title')).toMatch(/Compte JMAP : la lecture fonctionne/);
    expect(within(rowOf(list, fx.accounts[1]?.name ?? '')).queryByText('Lecture seule')).toBeNull();
  });

  async function openJmap(user: ReturnType<typeof userEvent.setup>) {
    const dialog = await choose(user, /^Autre/);
    await user.click(within(dialog).getByRole('button', { name: 'Réglages manuels (IMAP ou JMAP)' }));
    await user.click(within(dialog).getByRole('radio', { name: 'JMAP' }));
    return dialog;
  }

  it('tests and creates a JMAP account with no IMAP or SMTP field', async () => {
    const { user, list } = await open();
    const dialog = await openJmap(user);
    expect(within(dialog).queryByRole('button', { name: 'Continuer' })).toBeNull();
    expect(within(dialog).queryByRole('textbox', { name: 'Serveur IMAP' })).toBeNull();
    expect(within(dialog).getByText(/Laisser vide pour la découverte automatique/)).toBeTruthy();
    await user.type(within(dialog).getByRole('textbox', { name: 'Adresse e-mail' }), 'lea@jmap.test');
    await user.type(within(dialog).getByRole('textbox', { name: 'Nom du compte' }), 'Lea JMAP');
    await user.type(within(dialog).getByLabelText('Mot de passe'), 'secret');
    await user.click(within(dialog).getByRole('button', { name: 'Tester la connexion' }));
    const result = await within(dialog).findByRole('list', { name: 'Test de connexion' });
    expect(within(result).getByText(/Compte JMAP : Connecté/)).toBeTruthy();
    expect(within(result).getByText(/Session trouvée : https:\/\/jmap\.test\/jmap\/session/)).toBeTruthy();
    const sent = calls('accounts.test')[0]?.body as Record<string, unknown>;
    expect(sent).toMatchObject({
      protocol: 'jmap',
      email_address: 'lea@jmap.test',
      auth_user: 'lea@jmap.test',
      auth_pass: 'secret',
    });
    for (const k of ['imap_host', 'imap_port', 'smtp_host', 'jmap_token', 'jmap_session_url'])
      expect(sent).not.toHaveProperty(k);

    await user.click(within(dialog).getByRole('button', { name: 'Ajouter' }));
    await waitFor(() => expect(nestedDialog()).toBeNull());
    const made = calls('accounts.create')[0]?.body as Record<string, unknown>;
    expect(made).toMatchObject({ protocol: 'jmap', name: 'Lea JMAP', auth_pass: 'secret' });
    expect(made).not.toHaveProperty('imap_host');
    expect(made).not.toHaveProperty('smtp_host');
    expect(calls('dav.discover')).toHaveLength(0);
    expect(await within(list).findByText('Lecture seule', { selector: 'span' })).toBeTruthy();
  });

  it('signs in with an API token and a session URL instead of a password', async () => {
    const { user } = await open();
    const dialog = await openJmap(user);
    await user.type(within(dialog).getByRole('textbox', { name: 'Adresse e-mail' }), 'lea@jmap.test');
    await user.type(within(dialog).getByRole('textbox', { name: 'Nom du compte' }), 'Lea');
    await user.type(
      within(dialog).getByRole('textbox', { name: /URL de session JMAP/ }),
      'https://mail.jmap.test',
    );
    await user.click(within(dialog).getByRole('radio', { name: "Jeton d'API" }));
    expect(within(dialog).queryByLabelText('Mot de passe')).toBeNull();
    await user.type(
      within(dialog).getByLabelText("Jeton d'API", { selector: 'input[type=password]' }),
      'tok123',
    );
    await user.click(within(dialog).getByRole('button', { name: 'Tester la connexion' }));
    await within(dialog).findByRole('list', { name: 'Test de connexion' });
    const sent = calls('accounts.test')[0]?.body as Record<string, unknown>;
    expect(sent).toMatchObject({
      protocol: 'jmap',
      jmap_session_url: 'https://mail.jmap.test',
      jmap_token: 'tok123',
    });
    expect(sent).not.toHaveProperty('auth_pass');
    expect(sent).not.toHaveProperty('auth_user');
  });

  it('says at the URL field that the address of a server found by the DNS alone must be typed, and why', async () => {
    const { user } = await open();
    const dialog = await openJmap(user);
    await user.type(within(dialog).getByRole('textbox', { name: 'Adresse e-mail' }), 'moi@ailleurs.test');
    await user.type(within(dialog).getByLabelText('Mot de passe'), 'secret');
    await user.click(within(dialog).getByRole('button', { name: 'Tester la connexion' }));
    const result = await within(dialog).findByRole('list', { name: 'Test de connexion' });
    expect(within(result).getByText('Compte JMAP : l’adresse du serveur est à saisir.')).toBeTruthy();
    // Neither the code that reads « Impossible de joindre le serveur » nor the server's English.
    expect(dialog.textContent).not.toContain('Impossible de joindre');
    expect(dialog.textContent).not.toContain('nothing was sent to it');
    const field = within(dialog).getByRole('textbox', { name: /URL de session JMAP/ });
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(dialog.textContent).toContain(
      'Saisissez l’adresse du serveur. Celui trouvé pour votre adresse (jmap.hosteur.test) est d’un autre domaine : Plimail ne lui envoie rien sans votre accord. Si c’est celui de votre fournisseur, saisissez https://jmap.hosteur.test/.well-known/jmap.',
    );
    // Typed, the warning goes away.
    await user.type(field, 'https://jmap.hosteur.test/.well-known/jmap');
    expect(dialog.textContent).not.toContain('Saisissez l’adresse du serveur');
  });

  it('shows the server error when the account cannot be created', async () => {
    const { user } = await open();
    const dialog = await openJmap(user);
    await user.type(within(dialog).getByRole('textbox', { name: 'Adresse e-mail' }), 'lea@jmap.test');
    await user.type(within(dialog).getByRole('textbox', { name: 'Nom du compte' }), 'Lea');
    await user.type(
      within(dialog).getByRole('textbox', { name: /URL de session JMAP/ }),
      'https://introuvable.test',
    );
    await user.type(within(dialog).getByLabelText('Mot de passe'), 'secret');
    // The test finds no session but signs in: pass it, then creation is refused.
    await user.click(within(dialog).getByRole('button', { name: 'Ajouter' }));
    expect(await within(dialog).findByText(/Aucun serveur JMAP trouvé à cette adresse/)).toBeTruthy();
  });
});

describe('add an account', () => {
  async function fillAndDetect(user: ReturnType<typeof userEvent.setup>, email: string) {
    const dialog = await choose(user, /^Autre/);
    await user.type(within(dialog).getByRole('textbox', { name: 'Adresse e-mail' }), email);
    await user.click(within(dialog).getByRole('button', { name: 'Continuer' }));
    return dialog;
  }

  it('detects the servers, tests them without saving, then creates the account', async () => {
    const { user, list } = await open();
    const dialog = await fillAndDetect(user, 'marie@exemple.ch');
    expect(await within(dialog).findByText(/Réglages de exemple\.ch trouvés/)).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: 'Afficher les réglages du serveur' }));
    expect(within(dialog).getByRole('textbox', { name: 'Serveur IMAP' })).toHaveProperty(
      'value',
      'imap.exemple.ch',
    );
    expect(within(dialog).getByRole('textbox', { name: 'Serveur SMTP' })).toHaveProperty(
      'value',
      'smtp.exemple.ch',
    );
    expect(within(dialog).getByRole('combobox', { name: 'Chiffrement SMTP' })).toHaveProperty(
      'value',
      'STARTTLS',
    );
    await user.type(within(dialog).getByLabelText('Mot de passe'), 'secret');
    await user.click(within(dialog).getByRole('button', { name: 'Tester la connexion' }));

    const result = await within(dialog).findByRole('list', { name: 'Test de connexion' });
    expect(within(result).getByText(/Réception \(IMAP\) : connecté/)).toBeTruthy();
    expect(within(result).getByText(/Envoi \(SMTP\) : connecté/)).toBeTruthy();
    // Nothing is saved by a test, and it carries the form's values and no account id.
    expect(calls('accounts.create')).toHaveLength(0);
    expect(within(list).queryByText('exemple.ch')).toBeNull();
    expect(calls('accounts.test')[0]?.body).toMatchObject({
      email_address: 'marie@exemple.ch',
      imap_host: 'imap.exemple.ch',
      imap_port: 993,
      smtp_host: 'smtp.exemple.ch',
      smtp_port: 587,
      smtp_tls: 'STARTTLS',
      auth_user: 'marie@exemple.ch',
      auth_pass: 'secret',
    });
    expect(calls('accounts.test')[0]?.body).not.toHaveProperty('accountId');

    await user.click(within(dialog).getByRole('button', { name: 'Ajouter' }));
    await waitFor(() => expect(nestedDialog()).toBeNull());
    expect(calls('accounts.test')).toHaveLength(1);
    expect(calls('accounts.create')[0]?.body).toMatchObject({
      email_address: 'marie@exemple.ch',
      name: 'exemple.ch',
      imap_host: 'imap.exemple.ch',
      auth_pass: 'secret',
    });
    expect(await within(list).findByText('exemple.ch')).toBeTruthy();
  });

  it('tests first when Ajouter is pressed, and creates only when the servers accept', async () => {
    const { user, list } = await open();
    const dialog = await fillAndDetect(user, 'zoe@exemple.ch');
    await within(dialog).findByText(/Réglages de exemple\.ch trouvés/);
    await user.type(within(dialog).getByLabelText('Mot de passe'), 'secret');
    await user.click(within(dialog).getByRole('button', { name: 'Ajouter' }));
    await waitFor(() => expect(nestedDialog()).toBeNull());
    expect(calls('accounts.test')).toHaveLength(1);
    expect(calls('accounts.create')).toHaveLength(1);
    expect(await within(list).findByText('exemple.ch')).toBeTruthy();
  });

  it('offers the calendar and the contacts found for the new account, both unticked', async () => {
    const { user } = await open();
    const dialog = await fillAndDetect(user, 'iris@cloud.test');
    await within(dialog).findByText(/Réglages de cloud\.test trouvés/);
    await user.type(within(dialog).getByLabelText('Mot de passe'), 'secret');
    await user.click(within(dialog).getByRole('button', { name: 'Ajouter' }));
    const offer = await screen.findByRole('dialog', { name: 'Agenda et contacts' });
    const cal = await within(offer).findByRole('checkbox', { name: /Activer l'agenda/ });
    const card = within(offer).getByRole('checkbox', { name: /Activer les contacts/ });
    expect(cal).toHaveProperty('checked', false);
    expect(card).toHaveProperty('checked', false);
    const created = calls('accounts.create')[0];
    expect(calls('dav.discover')).toHaveLength(1);
    await user.click(cal);
    await user.click(within(offer).getByRole('button', { name: 'Activer et terminer' }));
    await waitFor(() => expect(nestedDialog()).toBeNull());
    expect(created).toBeTruthy();
    expect(calls('calendar.addAccountFromMail')[0]?.body).toEqual({
      accountId: (calls('dav.discover')[0]?.body as { accountId: string } | undefined)?.accountId,
      serverUrl: 'https://cloud.test/remote.php/dav/',
    });
    expect(calls('addressBooks.addAccount')).toHaveLength(0);
  });

  it('creates nothing when the offer is left unticked', async () => {
    const { user } = await open();
    const dialog = await fillAndDetect(user, 'iris@cloud.test');
    await within(dialog).findByText(/Réglages de cloud\.test trouvés/);
    await user.type(within(dialog).getByLabelText('Mot de passe'), 'secret');
    await user.click(within(dialog).getByRole('button', { name: 'Ajouter' }));
    const offer = await screen.findByRole('dialog', { name: 'Agenda et contacts' });
    await within(offer).findByRole('checkbox', { name: /Activer les contacts/ });
    await user.click(within(offer).getByRole('button', { name: 'Terminer' }));
    await waitFor(() => expect(nestedDialog()).toBeNull());
    expect(calls('calendar.addAccountFromMail')).toHaveLength(0);
    expect(calls('addressBooks.addAccount')).toHaveLength(0);
  });

  it('shows the host of a server the DNS suggests outside the domain, unticked', async () => {
    const { user } = await open();
    const dialog = await fillAndDetect(user, 'iris@srv.test');
    await within(dialog).findByText(/Réglages de srv\.test trouvés/);
    await user.type(within(dialog).getByLabelText('Mot de passe'), 'secret');
    await user.click(within(dialog).getByRole('button', { name: 'Ajouter' }));
    const offer = await screen.findByRole('dialog', { name: 'Agenda et contacts' });
    const cal = await within(offer).findByRole('checkbox', {
      name: /Activer l'agenda \(sur dav\.hoster\.test\)/,
    });
    expect(cal).toHaveProperty('checked', false);
    expect(within(offer).getByText(/Plimail ne l'a pas contacté/)).toBeTruthy();
    expect(within(offer).queryByRole('checkbox', { name: /Activer les contacts/ })).toBeNull();
    await user.click(cal);
    // A server outside the domain: the mail password is asked again before anything is sent.
    const submit = within(offer).getByRole('button', { name: 'Activer et terminer' });
    expect(submit).toHaveProperty('disabled', true);
    const pw = within(offer).getByLabelText('Mot de passe du compte mail');
    await user.type(pw, 'wrong');
    await user.click(submit);
    expect(await within(offer).findByText("Ce n'est pas le mot de passe du compte mail.")).toBeTruthy();
    await user.clear(pw);
    await user.type(pw, 'secret');
    await user.click(submit);
    await waitFor(() => expect(nestedDialog()).toBeNull());
    expect(calls('calendar.addAccountFromMail').at(-1)?.body).toMatchObject({
      serverUrl: 'https://dav.hoster.test/dav/',
      confirmPassword: 'secret',
    });
  });

  it('says when the DAV server refused the mail password', async () => {
    const { user } = await open();
    const dialog = await fillAndDetect(user, 'iris@refuse.test');
    await within(dialog).findByText(/Réglages de refuse\.test trouvés/);
    await user.type(within(dialog).getByLabelText('Mot de passe'), 'secret');
    await user.click(within(dialog).getByRole('button', { name: 'Ajouter' }));
    const offer = await screen.findByRole('dialog', { name: 'Agenda et contacts' });
    expect(await within(offer).findByText(/a refusé le mot de passe/)).toBeTruthy();
    expect(within(offer).queryByRole('checkbox')).toBeNull();
  });

  it('shows the failure and creates nothing, until the person adds anyway', async () => {
    const { user, list } = await open();
    const dialog = await fillAndDetect(user, 'luc@exemple.ch');
    await within(dialog).findByText(/Réglages de exemple\.ch trouvés/);
    await user.type(within(dialog).getByLabelText('Mot de passe'), 'wrong');
    await user.click(within(dialog).getByRole('button', { name: 'Ajouter' }));
    expect(await within(dialog).findByText(/Réception \(IMAP\) : échec \(auth_failed\)/)).toBeTruthy();
    expect(within(dialog).getByText(/Identifiants refusés/)).toBeTruthy();
    expect(within(dialog).getByText(/refusé le nom d’utilisateur ou le mot de passe/)).toBeTruthy();
    expect(within(dialog).getByText(/Envoi \(SMTP\) : connecté/)).toBeTruthy();
    expect(calls('accounts.create')).toHaveLength(0);

    // Editing the form drops the stale result; fixing the password then passes.
    await user.clear(within(dialog).getByLabelText('Mot de passe'));
    expect(within(dialog).queryByRole('list', { name: 'Test de connexion' })).toBeNull();
    await user.type(within(dialog).getByLabelText('Mot de passe'), 'bon');
    await user.click(within(dialog).getByRole('button', { name: 'Tester la connexion' }));
    expect(await within(dialog).findByText(/Réception \(IMAP\) : connecté/)).toBeTruthy();
    expect(calls('accounts.create')).toHaveLength(0);

    // A server that stays down: the second press adds the account anyway.
    await user.click(within(dialog).getByRole('button', { name: 'Afficher les réglages du serveur' }));
    const host = within(dialog).getByRole('textbox', { name: 'Serveur IMAP' });
    await user.clear(host);
    await user.type(host, 'slow.exemple.ch');
    await user.click(within(dialog).getByRole('button', { name: 'Ajouter' }));
    expect(await within(dialog).findByText(/Réception \(IMAP\) : échec \(connection\)/)).toBeTruthy();
    expect(calls('accounts.create')).toHaveLength(0);
    await user.click(within(dialog).getByRole('button', { name: 'Ajouter quand même' }));
    await waitFor(() => expect(nestedDialog()).toBeNull());
    expect(calls('accounts.test')).toHaveLength(3);
    expect(calls('accounts.create')).toHaveLength(1);
    expect(await within(list).findByText('exemple.ch')).toBeTruthy();
  });

  it('says so when the lookup is rate limited and keeps the form usable', async () => {
    const { user } = await open();
    const dialog = await fillAndDetect(user, 'x@limite.test');
    expect(await within(dialog).findByText(/Trop de recherches/)).toBeTruthy();
    expect(within(dialog).getByRole('textbox', { name: 'Serveur IMAP' })).toBeTruthy();
  });

  it('says so when the lookup fails with a 502', async () => {
    const { user } = await open();
    const dialog = await fillAndDetect(user, 'x@panne.test');
    expect(await within(dialog).findByText(/La recherche a échoué/)).toBeTruthy();
  });

  describe('the first screen: who hosts the mailbox', () => {
    const go = vi.spyOn(navigation, 'go');
    beforeEach(() => go.mockReset().mockImplementation(() => {}));
    afterEach(() => go.mockReset());

    it('shows three choices with their brands, and no protocol, address or password', async () => {
      const { user } = await open();
      await user.click(screen.getByRole('button', { name: 'Ajouter un compte' }));
      const dialog = await screen.findByRole('dialog', { name: 'Ajouter un compte mail' });
      const list = within(dialog).getByRole('list', { name: 'Type de compte' });
      const buttons = within(list).getAllByRole('button');
      expect(buttons.map((b) => b.textContent)).toEqual([
        'GoogleGmail',
        'MicrosoftOutlook, Hotmail',
        'AutreToute autre adresse',
      ]);
      expect(within(dialog).queryByRole('textbox')).toBeNull();
      expect(dialog.textContent).not.toMatch(/IMAP|JMAP/);
      // The dialog has the keyboard and is read out; Tab goes from one to the next, and each is one press.
      expect(document.activeElement).toBe(dialog);
      await user.tab();
      expect(document.activeElement).toBe(buttons[0]);
      await user.tab();
      await user.keyboard('{Enter}');
      expect(await screen.findByRole('dialog', { name: 'Ajouter un compte Microsoft' })).toBeTruthy();
      await user.click(screen.getByRole('button', { name: 'Annuler' }));
    });

    it('« Autre » asks for the address alone, and the manual settings are in plain sight', async () => {
      const { user } = await open();
      const dialog = await choose(user, /^Autre/);
      expect(document.activeElement).toBe(within(dialog).getByRole('textbox', { name: 'Adresse e-mail' }));
      expect(within(dialog).queryByRole('radio')).toBeNull();
      expect(within(dialog).queryByLabelText(/Mot de passe/)).toBeNull();
      await user.click(within(dialog).getByRole('button', { name: 'Réglages manuels (IMAP ou JMAP)' }));
      // Nothing was looked up: the address is still typed here.
      expect(within(dialog).getByRole('textbox', { name: 'Adresse e-mail' })).toHaveProperty(
        'disabled',
        false,
      );
      expect(within(dialog).getByRole('textbox', { name: 'Serveur IMAP' })).toBeTruthy();
      await user.click(within(dialog).getByRole('radio', { name: 'JMAP' }));
      expect(within(dialog).queryByRole('textbox', { name: 'Serveur IMAP' })).toBeNull();
      expect(within(dialog).getByRole('textbox', { name: /URL de session JMAP/ })).toBeTruthy();
      // JMAP is left behind with its step.
      await user.click(within(dialog).getByRole('button', { name: 'Retour' }));
      await user.click(within(dialog).getByRole('button', { name: 'Retour' }));
      expect(await screen.findByRole('list', { name: 'Type de compte' })).toBeTruthy();
    });

    it('« Google » has the address and the app password on one screen, and no lookup', async () => {
      const { user, list } = await open();
      const dialog = await choose(user, /^Google/);
      expect(dialog.getAttribute('aria-labelledby')).toBeTruthy();
      expect(within(dialog).getByRole('heading', { name: 'Ajouter un compte Google' })).toBeTruthy();
      const add = within(dialog).getByRole('button', { name: 'Ajouter' });
      expect(add).toHaveProperty('disabled', true);
      await user.type(within(dialog).getByRole('textbox', { name: 'Adresse e-mail' }), 'noe@agence.test');
      await user.type(within(dialog).getByLabelText('Mot de passe d’application'), 'abcd efgh ijkl mnop');
      await user.click(add);
      await waitFor(() => expect(nestedDialog()).toBeNull());
      expect(calls('accounts.autodiscover')).toHaveLength(0);
      expect(calls('accounts.create')[0]?.body).toMatchObject({
        name: 'noe@agence.test',
        email_address: 'noe@agence.test',
        imap_host: 'imap.gmail.com',
        imap_port: 993,
        smtp_host: 'smtp.gmail.com',
        smtp_port: 587,
        smtp_tls: 'STARTTLS',
        auth_user: 'noe@agence.test',
        auth_pass: 'abcdefghijklmnop',
      });
      expect((await within(list).findAllByText(/noe@agence\.test/)).length).toBeGreaterThan(0);
    });

    it('« Google » says what to do when the password is refused, and keeps what was typed', async () => {
      const { user } = await open();
      const dialog = await choose(user, /^Google/);
      await user.type(within(dialog).getByRole('textbox', { name: 'Adresse e-mail' }), 'noe@gmail.com');
      await user.type(within(dialog).getByLabelText('Mot de passe d’application'), 'wrong{Enter}');
      expect((await within(dialog).findByRole('alert')).textContent).toBe(
        'Google a refusé la connexionVérifiez l’adresse et le mot de passe d’application, ou créez-en un nouveau.',
      );
      // Pressed again, it tries again: an account Google refuses is never added.
      await user.click(within(dialog).getByRole('button', { name: 'Ajouter' }));
      await waitFor(() => expect(calls('accounts.test')).toHaveLength(2));
      expect(calls('accounts.create')).toHaveLength(0);
      expect(within(dialog).getByRole('textbox', { name: 'Adresse e-mail' })).toHaveProperty(
        'value',
        'noe@gmail.com',
      );
    });

    it('« Google » with the address of another provider goes where it belongs, without its password', async () => {
      const { user } = await open();
      const dialog = await choose(user, /^Google/);
      await user.type(within(dialog).getByRole('textbox', { name: 'Adresse e-mail' }), 'marie@outlook.com');
      await user.type(within(dialog).getByLabelText('Mot de passe d’application'), 'secret{Enter}');
      expect(await screen.findByText(/connectez-vous avec marie@outlook\.com/)).toBeTruthy();
      expect(calls('accounts.test')).toHaveLength(0);
      expect(JSON.stringify(accountCalls)).not.toContain('secret');
      await user.click(screen.getByRole('button', { name: 'Annuler' }));
    });

    it('« Google » leaves for Google’s page when this server has its own app', async () => {
      oauthOffered.google = true;
      const { user } = await open();
      await user.click(screen.getByRole('button', { name: 'Ajouter un compte' }));
      await user.click(await screen.findByRole('button', { name: /^Google/ }));
      await waitFor(() => expect(go).toHaveBeenCalledWith('/oauth/google?from=settings'));
      expect(screen.queryByLabelText(/Mot de passe/)).toBeNull();
    });

    it('« Microsoft » gives the code at once, whoever signs in, and says where a work account goes', async () => {
      const { user, list } = await open();
      await choose(user, /^Microsoft/);
      expect((await screen.findByLabelText('Code à saisir chez Microsoft')).textContent).toBe('KX7PQ2MD');
      expect(screen.getByText(/connectez-vous à votre compte\./)).toBeTruthy();
      expect(await screen.findByText('Compte professionnel : activez d’abord Microsoft 365.')).toBeTruthy();
      expect(calls('accounts.autodiscover')).toHaveLength(0);
      expect(calls('oauth.deviceStart').map((c) => c.body)).toEqual([{}]);
      await waitFor(() => expect(nestedDialog()).toBeNull(), { timeout: 5_000 });
      expect(await within(list).findAllByText(/marie@outlook\.com/)).toBeTruthy();
    });

    it('« Microsoft » does not name an address typed for Google before', async () => {
      const { user } = await open();
      const dialog = await choose(user, /^Google/);
      await user.type(within(dialog).getByRole('textbox', { name: 'Adresse e-mail' }), 'noe@gmail.com');
      await user.click(within(dialog).getByRole('button', { name: 'Retour' }));
      await user.click(await screen.findByRole('button', { name: /^Microsoft/ }));
      expect(await screen.findByText(/connectez-vous à votre compte\./)).toBeTruthy();
      expect(screen.queryByText(/avec noe@gmail\.com/)).toBeNull();
      await user.click(screen.getByRole('button', { name: 'Annuler' }));
    });

    it('« Microsoft »: a work account goes to Microsoft’s page with this server’s own app', async () => {
      oauthOffered.microsoft = true;
      const { user } = await open();
      await choose(user, /^Microsoft/);
      await user.click(await screen.findByRole('button', { name: 'Se connecter avec Microsoft 365' }));
      expect(go).toHaveBeenCalledWith('/oauth/microsoft?from=settings');
      await user.click(screen.getByRole('button', { name: 'Retour' }));
      expect(await screen.findByRole('list', { name: 'Type de compte' })).toBeTruthy();
      await waitFor(() => expect(calls('oauth.deviceCancel')).toHaveLength(1));
    });

    it('« Microsoft »: someone who is not an administrator is told who can turn Microsoft 365 on', async () => {
      server.use(http.get('*/api/auth/me', () => HttpResponse.json({ user: { ...fx.me, isAdmin: false } })));
      const { user } = await open();
      await choose(user, /^Microsoft/);
      expect(
        await screen.findByText(
          'Compte professionnel : l’administrateur de ce serveur doit d’abord activer Microsoft 365.',
        ),
      ).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Activer Microsoft 365' })).toBeNull();
      await user.click(screen.getByRole('button', { name: 'Annuler' }));
    });

    it('« Microsoft » without an app for the code asks for the address, which says what can be done', async () => {
      oauthOffered.code = false;
      const { user } = await open();
      await choose(user, /^Microsoft/);
      const email = await screen.findByRole('textbox', { name: 'Adresse e-mail' });
      await user.type(email, 'marie@outlook.com{Enter}');
      expect(
        await screen.findByText(
          'Ce serveur ne peut pas encore connecter les comptes Outlook.com et Hotmail.',
        ),
      ).toBeTruthy();
      await user.click(screen.getByRole('button', { name: 'Retour' }));
      await user.click(await screen.findByRole('button', { name: 'Retour' }));
      expect(await screen.findByRole('list', { name: 'Type de compte' })).toBeTruthy();
    });
  });

  describe('a Google or Microsoft address', () => {
    const go = vi.spyOn(navigation, 'go');
    beforeEach(() => go.mockReset().mockImplementation(() => {}));
    afterEach(() => go.mockReset());

    it('sends the browser to Google with the address, and creates nothing here', async () => {
      oauthOffered.google = true;
      const { user } = await open();
      const dialog = await fillAndDetect(user, 'noe@gmail.com');
      await waitFor(() => expect(go).toHaveBeenCalledTimes(1));
      expect(go).toHaveBeenCalledWith('/oauth/google?email=noe%40gmail.com&from=settings');
      expect(within(dialog).queryByLabelText('Mot de passe')).toBeNull();
      expect(await within(dialog).findByText('Redirection vers Google…')).toBeTruthy();
      expect(calls('accounts.create')).toHaveLength(0);
    });

    it('sends the browser to Microsoft for a work address, when the server has its own app', async () => {
      oauthOffered.microsoft = true;
      const { user } = await open();
      await fillAndDetect(user, 'marie@entreprise.test');
      await waitFor(() =>
        expect(go).toHaveBeenCalledWith('/oauth/microsoft?email=marie%40entreprise.test&from=settings'),
      );
    });

    it('asks for an app password, right under its steps, when this server has no Google sign-in', async () => {
      const { user } = await open();
      await fillAndDetect(user, 'noe@agence.test');
      const field = await screen.findByLabelText('Mot de passe d’application');
      const dialog = screen.getByRole('dialog');
      const steps = within(dialog).getByRole('region', { name: 'Aide pour Gmail' });
      expect(within(steps).getAllByRole('link')).toHaveLength(2);
      const next = [...dialog.querySelectorAll('input:not([type=radio])')].find(
        (x) => steps.compareDocumentPosition(x) & Node.DOCUMENT_POSITION_FOLLOWING,
      );
      expect(next).toBe(field);
      expect(within(dialog).queryByText(/n'est pas disponible sur ce serveur/)).toBeNull();
      expect(within(dialog).queryByRole('link', { name: /Se connecter avec/ })).toBeNull();
      expect(within(dialog).queryByRole('button', { name: /Google/ })).toBeNull();
      expect(go).not.toHaveBeenCalled();
      // Pasted as Google shows it.
      await user.type(field, 'abcd efgh ijkl mnop');
      await user.click(within(dialog).getByRole('button', { name: 'Ajouter' }));
      await waitFor(() => expect(calls('accounts.create')).toHaveLength(1));
      expect(calls('accounts.create')[0]?.body).toMatchObject({ auth_pass: 'abcdefghijklmnop' });
    });

    describe('Outlook.com and Hotmail: a code', () => {
      const CODE = 'Code à saisir chez Microsoft';
      const opened = vi.spyOn(window, 'open');
      beforeEach(() => opened.mockReset().mockReturnValue(null));

      it('shows the code, opens Microsoft, and closes by itself once the account is there', async () => {
        const { user } = await open();
        const dialog = await fillAndDetect(user, 'marie@hotmail.com');
        expect((await within(document.body).findByLabelText(CODE)).textContent).toBe('KX7PQ2MD');
        expect(screen.getByText(/connectez-vous avec marie@hotmail\.com/)).toBeTruthy();
        expect(screen.queryByLabelText(/Mot de passe/)).toBeNull();
        await user.click(screen.getByRole('button', { name: 'Copier' }));
        expect(await screen.findByRole('button', { name: 'Copié' })).toBeTruthy();
        expect(await navigator.clipboard.readText()).toBe('KX7PQ2MD');
        await user.click(screen.getByRole('button', { name: 'Ouvrir la page de Microsoft' }));
        expect(opened).toHaveBeenCalledWith('https://www.microsoft.com/link', '_blank', 'noopener');
        await waitFor(
          () => expect(screen.queryByRole('dialog', { name: 'Ajouter un compte Microsoft' })).toBeNull(),
          {
            timeout: 5_000,
          },
        );
        expect(dialog.isConnected).toBe(false);
        expect(await screen.findAllByText(/marie@hotmail\.com/)).toBeTruthy();
        expect(calls('oauth.deviceStart')).toHaveLength(1);
        expect(calls('oauth.deviceCancel')).toHaveLength(0);
        expect(calls('accounts.create')).toHaveLength(0);
      });

      it.each([
        ['refus@outlook.com', 'L’accès a été refusé chez Microsoft.', 'Recommencer'],
        ['expire@outlook.com', 'Ce code n’est plus valable. Demandez-en un nouveau.', 'Nouveau code'],
      ])('%s: says it, and one button takes a new code', async (email, text, action) => {
        const { user } = await open();
        await fillAndDetect(user, email);
        expect((await screen.findByRole('alert', undefined, { timeout: 5_000 })).textContent).toBe(text);
        await user.click(screen.getByRole('button', { name: action }));
        expect(await screen.findByLabelText(CODE)).toBeTruthy();
        expect(calls('oauth.deviceStart')).toHaveLength(2);
        // The new code given up before the test ends: the next one counts its own.
        await user.click(screen.getByRole('button', { name: 'Annuler' }));
        await waitFor(() => expect(calls('oauth.deviceCancel')).toHaveLength(1));
      });

      it('cancelled: the server is told, and nothing is added', async () => {
        const { user } = await open();
        await fillAndDetect(user, 'marie@outlook.com');
        await screen.findByLabelText(CODE);
        await user.click(screen.getByRole('button', { name: 'Annuler' }));
        await waitFor(() => expect(calls('oauth.deviceCancel')).toHaveLength(1));
        expect(screen.queryByText('marie@outlook.com')).toBeNull();
      });

      it('IMAP still off at Outlook.com: says where to turn it on, and tries again without a new code', async () => {
        const { user } = await open();
        await fillAndDetect(user, 'imap@outlook.com');
        const alert = await screen.findByRole('alert', undefined, { timeout: 5_000 });
        expect(alert.textContent).toContain('Outlook.com bloque encore l’accès à cette boîte.');
        expect(alert.textContent).toContain('Laisser les appareils et applications utiliser IMAP');
        expect(screen.getByRole('link', { name: 'Ouvrir Outlook.com' })).toBeTruthy();
        await user.click(screen.getByRole('button', { name: 'Réessayer' }));
        await waitFor(() =>
          expect(screen.queryByRole('dialog', { name: 'Ajouter un compte Microsoft' })).toBeNull(),
        );
        expect(calls('oauth.deviceStart')).toHaveLength(1);
      });

      it('a release without its Microsoft app says so, and asks for no password', async () => {
        oauthOffered.code = false;
        const { user } = await open();
        await fillAndDetect(user, 'marie@outlook.com');
        expect(
          await screen.findByText(
            'Ce serveur ne peut pas encore connecter les comptes Outlook.com et Hotmail.',
          ),
        ).toBeTruthy();
        expect(screen.queryByLabelText(/Mot de passe/)).toBeNull();
        await user.click(screen.getByRole('button', { name: 'Retour' }));
        expect(await screen.findByRole('textbox', { name: 'Adresse e-mail' })).toHaveProperty(
          'disabled',
          false,
        );
      });
    });

    describe('Microsoft 365 without an app of this server', () => {
      it('leads an administrator to where it is turned on', async () => {
        const { user } = await open();
        await fillAndDetect(user, 'marie@entreprise.test');
        expect(await screen.findByText(/Activez d’abord Microsoft 365 sur ce serveur/)).toBeTruthy();
        await user.click(screen.getByRole('button', { name: 'Activer Microsoft 365' }));
        expect(await screen.findByRole('dialog', { name: 'Services et clés' })).toBeTruthy();
      });

      it('tells anyone else who can turn it on, and still takes another server', async () => {
        server.use(
          http.get('*/api/auth/me', () => HttpResponse.json({ user: { ...fx.me, isAdmin: false } })),
        );
        const { user } = await open();
        await fillAndDetect(user, 'marie@entreprise.test');
        expect(
          await screen.findByText(/L’administrateur de ce serveur doit d’abord activer Microsoft 365/),
        ).toBeTruthy();
        expect(screen.queryByRole('button', { name: 'Activer Microsoft 365' })).toBeNull();
        await user.click(screen.getByRole('button', { name: 'Saisir un autre serveur' }));
        expect(((await screen.findByLabelText('Serveur IMAP')) as HTMLInputElement).value).toBe('');
      });
    });

    it('does not send an ordinary address anywhere: it gets the password form', async () => {
      oauthOffered.google = true;
      oauthOffered.microsoft = true;
      const { user } = await open();
      const dialog = await fillAndDetect(user, 'marie@exemple.ch');
      expect(await within(dialog).findByLabelText('Mot de passe')).toBeTruthy();
      expect(within(dialog).queryByText(/n'est pas disponible sur ce serveur/)).toBeNull();
      expect(go).not.toHaveBeenCalled();
    });

    it('lets the person go back and type another address', async () => {
      const { user } = await open();
      const dialog = await fillAndDetect(user, 'marie@exemple.ch');
      await within(dialog).findByLabelText('Mot de passe');
      await user.click(within(dialog).getByRole('button', { name: 'Retour' }));
      const email = within(dialog).getByRole('textbox', { name: 'Adresse e-mail' });
      expect(email).toHaveProperty('disabled', false);
      expect(within(dialog).queryByLabelText('Mot de passe')).toBeNull();
    });
  });
});

describe('the sign-in links', () => {
  it('names the account to sign in again (repair), and the address of a new one', () => {
    expect(oauthStartHref('google', { accountId: 'a-1' })).toBe('/oauth/google?accountId=a-1');
    expect(oauthStartHref('microsoft', { email: 'a@b.co', from: 'app' })).toBe(
      '/oauth/microsoft?email=a%40b.co&from=app',
    );
  });
});

describe('signing in again with a code', () => {
  afterEach(() => window.history.replaceState(null, '', '/'));

  it('opens from the address the server sends the browser to, for that account, once', async () => {
    const id = fx.accounts[0]?.id as string;
    window.history.replaceState(null, '', `/settings/accounts?signin=${id}`);
    const user = userEvent.setup();
    // The dialog hides the page behind it.
    await renderApp(`/settings/accounts?signin=${id}`);
    const dialog = await screen.findByRole('dialog', {
      name: `Reconnecter ${fx.accounts[0]?.email_address}`,
    });
    expect(await within(dialog).findByLabelText('Code à saisir chez Microsoft')).toBeTruthy();
    expect(calls('oauth.deviceStart')[0]?.body).toEqual({ accountId: id });
    expect(window.location.search).toBe('');
    await user.click(within(dialog).getByRole('button', { name: 'Annuler' }));
    await waitFor(() => expect(calls('oauth.deviceCancel')).toHaveLength(1));
  });
});

describe('OAuth result', () => {
  afterEach(() => window.history.replaceState(null, '', '/'));

  it('reads the outcome once, says it, and cleans the address', async () => {
    let reads = 0;
    server.use(
      http.get('*/oauth/result', () => {
        reads++;
        return HttpResponse.json({
          result: { ok: true, provider: 'google', accountId: 'a1', email: 'noe@gmail.com', created: true },
        });
      }),
    );
    window.history.replaceState(null, '', '/settings/accounts?oauth_success=google&oauth_result=1');
    const queryClient = new QueryClient();
    render(
      <QueryClientProvider client={queryClient}>
        <OAuthResultNotice />
      </QueryClientProvider>,
    );
    expect(await screen.findByText('noe@gmail.com est connecté.')).toBeTruthy();
    expect(window.location.search).toBe('');
    expect(reads).toBe(1);
  });

  it('explains a sign-in made with another address', async () => {
    server.use(
      http.get('*/oauth/result', () =>
        HttpResponse.json({
          result: {
            ok: false,
            provider: 'microsoft',
            error: 'wrong_account',
            signedInAs: 'x@contoso.example',
            expected: 'y@contoso.example',
          },
        }),
      ),
    );
    window.history.replaceState(null, '', '/?oauth_error=wrong_account&oauth_result=1');
    render(
      <QueryClientProvider client={new QueryClient()}>
        <OAuthResultNotice />
      </QueryClientProvider>,
    );
    expect(await screen.findByText(/avec x@contoso.example, pas avec y@contoso.example/)).toBeTruthy();
    expect(screen.getByText("La connexion avec Microsoft n'a pas abouti")).toBeTruthy();
  });

  it('shows nothing without oauth parameters', () => {
    const { container } = render(
      <QueryClientProvider client={new QueryClient()}>
        <OAuthResultNotice />
      </QueryClientProvider>,
    );
    expect(container.textContent).toBe('');
  });
});

describe('edit an account', () => {
  async function edit(name: string) {
    const { user, list } = await open();
    await pick(user, rowOf(list, name), name, 'Modifier');
    const dialog = await screen.findByRole('dialog', { name: `Modifier ${name}` });
    return { user, list, dialog };
  }

  it('asks for the password again when the server changes', async () => {
    const { user, dialog } = await edit('Perso');
    const host = within(dialog).getByRole('textbox', { name: 'Serveur IMAP' });
    await user.clear(host);
    await user.type(host, 'imap.autre.test');
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    expect(await within(dialog).findByText(/saisissez à nouveau le mot de passe/)).toBeTruthy();
    expect(calls('accounts.update')).toHaveLength(0);

    await user.type(within(dialog).getByLabelText('Mot de passe'), 'nouveau');
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(nestedDialog()).toBeNull());
    expect(calls('accounts.update')[0]?.body).toMatchObject({
      imap_host: 'imap.autre.test',
      auth_pass: 'nouveau',
    });
  });

  it('tests the edited settings without saving them, with the saved password for the account', async () => {
    const { user, dialog } = await edit('Perso');
    const host = within(dialog).getByRole('textbox', { name: 'Serveur IMAP' });
    await user.clear(host);
    await user.type(host, 'slow.perso.test');
    await user.click(within(dialog).getByRole('button', { name: 'Tester la connexion' }));
    expect(await within(dialog).findByText(/Réception \(IMAP\) : échec \(connection\)/)).toBeTruthy();
    const sent = calls('accounts.test')[0]?.body as Record<string, unknown>;
    expect(sent).toMatchObject({ accountId: expect.any(String), imap_host: 'slow.perso.test' });
    expect(sent).not.toHaveProperty('auth_pass');
    expect(calls('accounts.update')).toHaveLength(0);
  });

  it('says on the field which password the server asks for again', async () => {
    const { user, dialog } = await edit('Perso');
    let password = 'imap';
    server.use(
      http.put('*/api/accounts/:id', () =>
        HttpResponse.json(
          { error: 'Password required', code: 'password_required_for_host', password },
          { status: 400 },
        ),
      ),
    );
    await user.type(within(dialog).getByLabelText('Nom du compte'), ' bis');
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    const again = /Ressaisissez le mot de passe pour changer la connexion/;
    expect(await within(dialog).findByText(again)).toBeTruthy();
    expect(within(dialog).getByLabelText('Mot de passe').getAttribute('aria-invalid')).toBe('true');
    // A test of the connection answers the same way.
    password = 'smtp';
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() =>
      expect(
        within(dialog)
          .getByLabelText(/Mot de passe SMTP/)
          .getAttribute('aria-invalid'),
      ).toBe('true'),
    );
  });

  it('does not send an encryption it only guessed, so that a new name asks for no password', async () => {
    const { user, dialog } = await edit('Perso');
    await user.type(within(dialog).getByLabelText('Nom du compte'), ' bis');
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(nestedDialog()).toBeNull());
    expect(calls('accounts.update')[0]?.body).not.toHaveProperty('smtp_tls');
    expect(calls('accounts.update')[0]?.body).not.toHaveProperty('smtp_port');
  });

  it('saves the name, the sender name and the unified inbox flag', async () => {
    const { user, list, dialog } = await edit('Perso');
    const name = within(dialog).getByLabelText('Nom du compte');
    await user.clear(name);
    await user.type(name, 'Maison');
    await user.click(within(dialog).getByRole('checkbox', { name: 'Inclure dans la boîte unifiée' }));
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(nestedDialog()).toBeNull());
    expect(await within(list).findByText('Maison')).toBeTruthy();
    expect(calls('accounts.update')[0]?.body).toMatchObject({
      name: 'Maison',
      include_in_unified_inbox: false,
    });
  });

  it('marks the default identity and changes it', async () => {
    const { user, dialog } = await edit('Perso');
    const aliases = await within(dialog).findByRole('list', { name: 'Autres adresses d’envoi du compte' });
    // Nothing chosen yet: the first account's own address is the default.
    expect(await within(aliases).findByText('Par défaut')).toBeTruthy();
    await user.click(within(aliases).getByRole('button', { name: /noe\+pro@perso.test par défaut/ }));
    await waitFor(() =>
      expect(preferencePatches.at(-1)?.defaultSender).toMatch(/^alias:[0-9a-f-]+:[0-9a-f-]+$/),
    );
    const row = (await within(aliases).findByText('noe+pro@perso.test')).closest('li') as HTMLElement;
    expect(within(row).getByText('Par défaut')).toBeTruthy();
    expect(within(aliases).getAllByText('Par défaut')).toHaveLength(1);
  });

  it('lists identities and adds one', async () => {
    const { user, dialog } = await edit('Perso');
    const aliases = await within(dialog).findByRole('list', { name: 'Autres adresses d’envoi du compte' });
    expect(within(aliases).getByText('noe+pro@perso.test')).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: 'Ajouter une adresse' }));
    const form = await screen.findByRole('dialog', { name: 'Ajouter une adresse' });
    await user.type(within(form).getByLabelText("Nom d'affichage"), 'Noé asso');
    await user.type(within(form).getByLabelText('Adresse'), 'noe@asso.test');
    await user.click(within(form).getByRole('button', { name: 'Enregistrer' }));
    expect(await within(dialog).findByText('noe@asso.test')).toBeTruthy();
    expect(calls('accounts.createAlias')).toHaveLength(1);
    // The account form behind was not submitted by the identity form.
    expect(calls('accounts.update')).toHaveLength(0);
  });

  it('deletes an identity only after confirmation', async () => {
    const { user, dialog } = await edit('Perso');
    await user.click(
      await within(dialog).findByRole('button', { name: 'Supprimer l’adresse noe+pro@perso.test' }),
    );
    const confirm = await screen.findByRole('alertdialog', {
      name: 'Supprimer l’adresse noe+pro@perso.test ?',
    });
    expect(calls('accounts.deleteAlias')).toHaveLength(0);
    await user.click(within(confirm).getByRole('button', { name: 'Supprimer l’adresse' }));
    await waitFor(() => expect(within(dialog).queryByText('noe+pro@perso.test')).toBeNull());
    expect(calls('accounts.deleteAlias')).toHaveLength(1);
  });
});

describe('CalDAV calendars', () => {
  it('lists the account, adds one and deletes one after confirmation', async () => {
    const { user } = await open();
    const list = await screen.findByRole('list', { name: 'Comptes d’agenda' });
    expect(within(list).getByText('Radicale')).toBeTruthy();
    expect(within(list).getByText(/2 agendas/)).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Ajouter un agenda' }));
    const dialog = await screen.findByRole('dialog', { name: 'Ajouter un agenda' });
    await user.type(within(dialog).getByLabelText('Adresse du serveur'), 'https://cal.exemple.ch/dav/');
    await user.type(within(dialog).getByLabelText("Nom d'utilisateur"), 'marie');
    await user.type(within(dialog).getByLabelText('Mot de passe'), 'secret');
    await user.click(within(dialog).getByRole('button', { name: 'Ajouter' }));
    expect(await within(list).findByText('cal.exemple.ch')).toBeTruthy();

    const row = rowOf(list, 'cal.exemple.ch');
    await pick(user, row, 'cal.exemple.ch', 'Supprimer');
    const confirm = await screen.findByRole('alertdialog', {
      name: 'Supprimer cal.exemple.ch et ses agendas ?',
    });
    await user.click(within(confirm).getByRole('button', { name: 'Annuler' }));
    expect(calls('calendar.removeAccount')).toHaveLength(0);
    await pick(user, row, 'cal.exemple.ch', 'Supprimer');
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Supprimer' }),
    );
    await waitFor(() => expect(within(list).queryByText('cal.exemple.ch')).toBeNull());
    expect(calls('calendar.removeAccount')).toHaveLength(1);
  });

  it('adds a calendar account from a mail account', async () => {
    const { user } = await open();
    const list = await screen.findByRole('list', { name: 'Comptes d’agenda' });
    await user.click(screen.getByRole('button', { name: 'Ajouter un agenda' }));
    const dialog = await screen.findByRole('dialog', { name: 'Ajouter un agenda' });
    await user.click(within(dialog).getByRole('checkbox', { name: 'Utiliser un de mes comptes mail' }));
    await within(dialog).findByRole('option', { name: 'noe@perso.test' });
    await user.click(within(dialog).getByRole('button', { name: 'Ajouter' }));
    expect(await within(list).findByText('noe@perso.test')).toBeTruthy();
    expect(calls('calendar.addAccountFromMail')).toHaveLength(1);
  });

  it('synchronizes an account', async () => {
    const { user } = await open();
    const list = await screen.findByRole('list', { name: 'Comptes d’agenda' });
    await pick(user, rowOf(list, 'Radicale'), 'Radicale', 'Synchroniser');
    expect(await screen.findByText('Radicale : synchronisé.')).toBeTruthy();
    expect(calls('calendar.syncAccount')).toHaveLength(1);
  });
});

describe('CardDAV address books', () => {
  it('lists the account, adds one and deletes one after confirmation', async () => {
    const { user } = await open();
    const list = await screen.findByRole('list', { name: 'Comptes de contacts' });
    expect(within(list).getByText('Contacts perso')).toBeTruthy();
    expect(within(list).getByText(/1 carnet, 84 contacts/)).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Ajouter un carnet' }));
    const dialog = await screen.findByRole('dialog', { name: 'Ajouter un carnet' });
    await user.type(within(dialog).getByLabelText('Adresse du serveur'), 'https://carnet.exemple.ch/dav/');
    await user.type(within(dialog).getByLabelText("Nom d'utilisateur"), 'marie');
    await user.type(within(dialog).getByLabelText('Mot de passe'), 'secret');
    await user.click(within(dialog).getByRole('button', { name: 'Ajouter' }));
    expect(await within(list).findByText('carnet.exemple.ch')).toBeTruthy();
    expect(calls('addressBooks.addAccount')[0]?.body).toMatchObject({
      username: 'marie',
      password: 'secret',
    });

    await pick(user, rowOf(list, 'carnet.exemple.ch'), 'carnet.exemple.ch', 'Supprimer');
    const confirm = await screen.findByRole('alertdialog', {
      name: 'Supprimer carnet.exemple.ch et ses contacts ?',
    });
    await user.click(within(confirm).getByRole('button', { name: 'Supprimer' }));
    await waitFor(() => expect(within(list).queryByText('carnet.exemple.ch')).toBeNull());
    expect(calls('addressBooks.removeAccount')).toHaveLength(1);
  });

  it('says the feature is not available when the server answers 404', async () => {
    server.use(http.get('*/api/address-books/accounts', () => new HttpResponse(null, { status: 404 })));
    await open();
    expect(await screen.findByText('Pas encore disponible sur ce serveur.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Ajouter un carnet' })).toBeNull();
    expect(screen.getByRole('list', { name: 'Comptes mail' })).toBeTruthy();
  });
});

describe('Mon profil', () => {
  it('sets the name the others see, and keeps the username as the empty value', async () => {
    const { user } = await open();
    const group = screen.getByRole('region', { name: 'Comptes' });
    const field = within(group).getByRole('textbox', { name: 'Mon nom dans la messagerie' });
    expect((field as HTMLInputElement).value).toBe('Noé');
    const save = within(group).getByRole('button', { name: 'Enregistrer' });
    expect((save as HTMLButtonElement).disabled).toBe(true);
    await user.clear(field);
    await user.type(field, 'Noé L.');
    await user.click(save);
    expect(await within(group).findByText('Nom enregistré.')).toBeTruthy();
    // The new name is the one the app reads from now on (auth.me).
    await waitFor(() => expect(screen.getAllByText('Noé L.').length).toBeGreaterThan(0));
    await user.clear(field);
    await user.click(within(group).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect((field as HTMLInputElement).value).toBe(''));
    expect((field as HTMLInputElement).placeholder).toBe('noe');
  });
});
