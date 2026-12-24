// The backup page, on the mock server (msw): no real instance is read, written or restored.
import { screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { beforeEach, describe, expect, it } from 'vitest';
import { adminHandlers, adminMock, resetAdminMocks } from '../mocks/admin.ts';
import { server } from '../mocks/server.ts';
import { renderApp } from '../test/renderApp.tsx';

beforeEach(() => {
  resetAdminMocks();
  server.use(...adminHandlers);
});

const SECRET = 'correct-horse';
const inFiveMinutes = () => new Date(Date.now() + 5 * 60_000).toISOString();

async function open() {
  const user = userEvent.setup();
  await renderApp('/settings/admin/backup');
  await screen.findByRole('heading', { level: 1, name: 'Sauvegarde' });
  await screen.findByRole('region', { name: 'Confirmer votre identité' });
  return user;
}

const archive = () =>
  new File([new Uint8Array([31, 139, 8, 0])], 'plimail-backup.tar.gz', { type: 'application/gzip' });

describe('admin: backup, confirmation', () => {
  it('locks the download and the restore until the admin confirms their password', async () => {
    const user = await open();
    expect(screen.getAllByText("Confirmez d'abord votre identité.")).toHaveLength(2);
    expect(screen.queryByRole('button', { name: 'Préparer la sauvegarde' })).toBeNull();
    await user.type(screen.getByLabelText('Mot de passe'), 'nope');
    await user.click(screen.getByRole('button', { name: 'Confirmer' }));
    expect(await screen.findByText('Mot de passe incorrect.')).toBeTruthy();
    await user.clear(screen.getByLabelText('Mot de passe'));
    await user.type(screen.getByLabelText('Mot de passe'), SECRET);
    await user.click(screen.getByRole('button', { name: 'Confirmer' }));
    expect(await screen.findByRole('button', { name: 'Préparer la sauvegarde' })).toBeTruthy();
    expect(screen.getByText(/Identité confirmée jusqu'à/)).toBeTruthy();
  });

  it('asks for the two-factor code when the admin has one', async () => {
    adminMock.reauth = 'totp';
    adminMock.reauthSecret = '123456';
    const user = await open();
    await user.type(screen.getByLabelText('Code de double authentification'), '123456');
    await user.click(screen.getByRole('button', { name: 'Confirmer' }));
    expect(await screen.findByRole('button', { name: 'Préparer la sauvegarde' })).toBeTruthy();
  });

  it('explains why an admin without a password cannot back up', async () => {
    adminMock.reauth = 'oidc';
    await open();
    expect(screen.getByText(/n'a pas de mot de passe/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Confirmer' })).toBeNull();
  });
});

describe('admin: backup, download', () => {
  it('needs a passphrase of 12 characters, typed twice, then offers a one-time link', async () => {
    adminMock.confirmedUntil = inFiveMinutes();
    const user = await open();
    await user.type(screen.getByLabelText('Phrase secrète'), 'short');
    await user.click(screen.getByRole('button', { name: 'Préparer la sauvegarde' }));
    expect(await screen.findByText('Au moins 12 caractères.')).toBeTruthy();
    expect(adminMock.prepareBodies).toHaveLength(0);

    await user.clear(screen.getByLabelText('Phrase secrète'));
    await user.type(screen.getByLabelText('Phrase secrète'), 'a long passphrase');
    await user.type(screen.getByLabelText('Confirmer la phrase secrète'), 'another one entirely');
    await user.click(screen.getByRole('button', { name: 'Préparer la sauvegarde' }));
    expect(await screen.findByText('Les deux phrases ne correspondent pas.')).toBeTruthy();
    expect(adminMock.prepareBodies).toHaveLength(0);

    await user.clear(screen.getByLabelText('Confirmer la phrase secrète'));
    await user.type(screen.getByLabelText('Confirmer la phrase secrète'), 'a long passphrase');
    await user.click(screen.getByRole('button', { name: 'Préparer la sauvegarde' }));
    const link = await screen.findByRole('link', { name: 'Télécharger la sauvegarde' });
    expect(link.getAttribute('href')).toBe(`/api/admin/backup?token=${'f'.repeat(64)}`);
    expect(adminMock.prepareBodies[0]).toEqual({ includeSecrets: true, passphrase: 'a long passphrase' });
    expect(screen.getByText(/Les clés d'accès ne sont jamais sauvegardées/)).toBeTruthy();
  });

  it('can leave the secrets out, and says what that costs', async () => {
    adminMock.confirmedUntil = inFiveMinutes();
    const user = await open();
    await user.click(screen.getByRole('switch', { name: 'Inclure mots de passe et clés' }));
    expect(screen.getByText(/ressaisir/)).toBeTruthy();
    await user.type(screen.getByLabelText('Phrase secrète'), 'a long passphrase');
    await user.type(screen.getByLabelText('Confirmer la phrase secrète'), 'a long passphrase');
    await user.click(screen.getByRole('button', { name: 'Préparer la sauvegarde' }));
    await screen.findByRole('link', { name: 'Télécharger la sauvegarde' });
    expect(adminMock.prepareBodies[0]).toMatchObject({ includeSecrets: false });
  });
});

describe('admin: backup, over the size a restore takes', () => {
  const over = { what: 'file', size: 109_549_247, max: 52_428_800, setting: 110_100_480 };
  const words = /Ce fichier fait .*110.*, et ce serveur restaure .*52.* au plus.*BACKUP_MAX_BYTES=110100480/;

  it('says it right after the export, which still gives the file', async () => {
    adminMock.confirmedUntil = inFiveMinutes();
    adminMock.prepareWarnings = [{ code: 'over_restore_limit', message: 'over', over }];
    const user = await open();
    await user.type(screen.getByLabelText('Phrase secrète'), 'a long passphrase');
    await user.type(screen.getByLabelText('Confirmer la phrase secrète'), 'a long passphrase');
    await user.click(screen.getByRole('button', { name: 'Préparer la sauvegarde' }));
    expect(await screen.findByText(words)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Télécharger la sauvegarde' })).toBeTruthy();
  });

  it('says it when the restore refuses the file', async () => {
    adminMock.confirmedUntil = inFiveMinutes();
    server.use(
      http.post('*/api/admin/backup/restore', () =>
        HttpResponse.json({ error: 'over', code: 'too_large', maxBytes: over.max, over }, { status: 413 }),
      ),
    );
    const user = await open();
    await user.upload(screen.getByLabelText('Fichier de sauvegarde'), archive());
    await user.type(screen.getByLabelText('Phrase secrète de la sauvegarde'), 'a long passphrase');
    await user.click(screen.getByRole('button', { name: 'Analyser' }));
    expect(await screen.findByText(words)).toBeTruthy();
  });
});

describe('admin: backup, restore', () => {
  async function analyse(user: ReturnType<typeof userEvent.setup>, passphrase = 'a long passphrase') {
    await user.upload(screen.getByLabelText('Fichier de sauvegarde'), archive());
    await user.type(screen.getByLabelText('Phrase secrète de la sauvegarde'), passphrase);
    await user.click(screen.getByRole('button', { name: 'Analyser' }));
  }

  it('previews what the restore would do before writing anything', async () => {
    adminMock.confirmedUntil = inFiveMinutes();
    const user = await open();
    await analyse(user);
    expect(await screen.findByText('Ce que la restauration fera')).toBeTruthy();
    expect(adminMock.restoreCalls).toHaveLength(1);
    expect(adminMock.restoreCalls[0]).toMatchObject({
      query: { mode: 'replace', dryRun: '1' },
      passphrase: encodeURIComponent('a long passphrase'),
    });
    expect(adminMock.restoreCalls[0]?.bytes).toBe(4);
    expect(screen.getByText('Vous restez connecté.')).toBeTruthy();
    // Who gets a right back, by name; the data in words, its inner parts left out.
    expect(screen.getByText('Seront administrateurs, et ne le sont pas aujourd’hui : bob.')).toBeTruthy();
    expect(screen.getAllByText('Comptes mail')).toHaveLength(2);
    expect(screen.queryByText(/accountAlias|account_aliases|email_accounts/)).toBeNull();
    expect(screen.getByText(/Les clés d'accès ne sont jamais sauvegardées/)).toBeTruthy();
  });

  it('shows the server refusal in words, and no preview', async () => {
    adminMock.confirmedUntil = inFiveMinutes();
    const user = await open();
    await analyse(user, 'wrong-passphrase-1');
    expect(await screen.findByText('Phrase secrète incorrecte.')).toBeTruthy();
    expect(screen.queryByText('Ce que la restauration fera')).toBeNull();
  });

  it('restores only after the word RESTAURER is typed, with the wipe confirmation', async () => {
    adminMock.confirmedUntil = inFiveMinutes();
    const user = await open();
    await analyse(user);
    await screen.findByText('Ce que la restauration fera');
    await user.click(screen.getByRole('button', { name: 'Restaurer…' }));
    const d = await screen.findByRole('alertdialog', { name: "Remplacer toute l'instance ?" });
    expect(within(d).getByText(/dont 6 autres utilisateurs/)).toBeTruthy();
    const go = within(d).getByRole('button', { name: 'Remplacer et restaurer' });
    expect(go.hasAttribute('disabled') || go.getAttribute('aria-disabled') === 'true').toBe(true);
    await user.type(within(d).getByLabelText('Tapez « RESTAURER » pour confirmer'), 'restaurer');
    await user.click(go);
    expect(adminMock.restoreCalls).toHaveLength(1); // still only the dry run
    await user.clear(within(d).getByLabelText('Tapez « RESTAURER » pour confirmer'));
    await user.type(within(d).getByLabelText('Tapez « RESTAURER » pour confirmer'), 'RESTAURER');
    await user.click(within(d).getByRole('button', { name: 'Remplacer et restaurer' }));
    expect(await screen.findByText('Restauration terminée : 20 enregistrements.')).toBeTruthy();
    await waitFor(() => expect(adminMock.restoreCalls).toHaveLength(2));
    expect(adminMock.restoreCalls[1]?.query).toEqual({
      mode: 'replace',
      planHash: 'a'.repeat(64),
      confirm: 'wipe',
    });
    expect(screen.getByRole('button', { name: "Recharger l'application" })).toBeTruthy();
  });

  it('cancelling the confirmation writes nothing', async () => {
    adminMock.confirmedUntil = inFiveMinutes();
    const user = await open();
    await analyse(user);
    await screen.findByText('Ce que la restauration fera');
    await user.click(screen.getByRole('button', { name: 'Restaurer…' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Annuler' }));
    expect(adminMock.restoreCalls).toHaveLength(1);
  });
});
