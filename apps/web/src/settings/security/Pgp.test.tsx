import '../../test/pgpRealm.ts';
import { screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { generateKey } from 'openpgp';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { server } from '../../mocks/server.ts';
import { pgpHandlers, resetPgpMocks } from '../../mocks/settings/pgp.ts';
import { renderApp } from '../../test/renderApp.tsx';

beforeEach(() => {
  resetPgpMocks();
  server.use(...pgpHandlers);
});
afterEach(() => vi.restoreAllMocks());

async function open() {
  const user = userEvent.setup();
  await renderApp('/settings/security');
  await screen.findByRole('list', { name: 'Mes clés PGP' });
  return user;
}

const ownList = () => screen.getByRole('list', { name: 'Mes clés PGP' });
const ringList = () => screen.findByRole('list', { name: 'Clés publiques des correspondants' });

describe('Sécurité > PGP', () => {
  it('lists the user’s key and the correspondents’ keys, the private half never shown', async () => {
    await open();
    const own = within(ownList()).getAllByRole('listitem');
    expect(own).toHaveLength(1);
    expect(own[0]?.textContent).toContain('noe@gmail.test');
    expect(own[0]?.textContent).toContain('Protégée par une phrase de passe');
    expect(own[0]?.textContent).toContain('noe@gmail.test');
    expect(document.body.textContent).not.toContain('PRIVATE KEY BLOCK');
    const ring = within(await ringList()).getAllByRole('listitem');
    expect(ring[0]?.textContent).toContain('ann@example.org');
    expect(ring[0]?.textContent).toContain('Non vérifiée');
  });

  it('explains the keys in an (i), on a click, and not in a line under the title', async () => {
    const user = await open();
    expect(screen.queryByText(/Plimail ne connaît jamais/)).toBeNull();
    const [first] = screen.getAllByRole('button', { name: 'Information' });
    await user.click(first as HTMLElement);
    await user.unhover(first as HTMLElement);
    expect(await screen.findByText(/Plimail ne connaît jamais/)).toBeTruthy();
  });

  it('shows the same explanation on hover, and on keyboard focus', async () => {
    const user = await open();
    const [first] = screen.getAllByRole('button', { name: 'Information' });
    await user.hover(first as HTMLElement);
    expect(await screen.findByRole('tooltip')).toBeTruthy();
    await user.unhover(first as HTMLElement);
    await waitFor(() => expect(screen.queryByRole('tooltip')).toBeNull());
    (first as HTMLElement).focus();
    expect(await screen.findByRole('tooltip')).toBeTruthy();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('tooltip')).toBeNull());
    await user.keyboard('{Enter}');
    expect(await screen.findByRole('tooltip')).toBeTruthy();
    (first as HTMLElement).blur();
    expect(screen.getByRole('tooltip')).toBeTruthy();
    await user.click(document.body);
    await waitFor(() => expect(screen.queryByRole('tooltip')).toBeNull());
  });

  it('marks a correspondent’s key as verified, then removes it after asking', async () => {
    const user = await open();
    await user.click(screen.getByRole('button', { name: 'Actions pour ann@example.org' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Marquer comme vérifiée' }));
    await waitFor(() =>
      expect(
        within(screen.getByRole('list', { name: 'Clés publiques des correspondants' })).getByText('Vérifiée'),
      ).toBeTruthy(),
    );
    await user.click(screen.getByRole('button', { name: 'Actions pour ann@example.org' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Supprimer' }));
    const confirm = await screen.findByRole('alertdialog');
    await user.click(within(confirm).getByRole('button', { name: 'Supprimer' }));
    await waitFor(() => expect(screen.getByText('Aucune clé de correspondant.')).toBeTruthy());
  });

  it('imports a public key from pasted text into the keyring', async () => {
    const user = await open();
    const { publicKey } = await generateKey({
      type: 'ecc',
      curve: 'curve25519Legacy',
      userIDs: [{ email: 'claire@example.net' }],
      format: 'armored',
    });
    await user.click(screen.getByRole('button', { name: 'Importer une clé publique…' }));
    const dlg = await screen.findByRole('dialog');
    await user.click(within(dlg).getByRole('textbox', { name: 'Clé armorée (texte)' }));
    await user.paste(publicKey);
    expect(await within(dlg).findByText('Clé publique de claire@example.net.')).toBeTruthy();
    await user.click(within(dlg).getByRole('button', { name: 'Importer' }));
    await waitFor(() =>
      expect(
        within(screen.getByRole('list', { name: 'Clés publiques des correspondants' })).getByText(
          'claire@example.net',
        ),
      ).toBeTruthy(),
    );
  });

  it('refuses a private key pasted where only public keys belong', async () => {
    const user = await open();
    const { privateKey } = await generateKey({
      type: 'ecc',
      curve: 'curve25519Legacy',
      userIDs: [{ email: 'claire@example.net' }],
      passphrase: 'phrase longue',
      format: 'armored',
    });
    await user.click(screen.getByRole('button', { name: 'Importer une clé publique…' }));
    const dlg = await screen.findByRole('dialog');
    await user.click(within(dlg).getByRole('textbox', { name: 'Clé armorée (texte)' }));
    await user.paste(privateKey);
    expect(await within(dlg).findByText('C’est une clé privée : importez-la dans Mes clés.')).toBeTruthy();
    expect(within(dlg).getByRole('button', { name: 'Importer' }).hasAttribute('disabled')).toBe(true);
  });

  it('imports a private key without a passphrase only once it has one', async () => {
    const user = await open();
    const { privateKey } = await generateKey({
      type: 'ecc',
      curve: 'curve25519Legacy',
      userIDs: [{ email: 'claire@example.net' }],
      format: 'armored',
    });
    await user.click(screen.getByRole('button', { name: 'Ajouter une clé PGP' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Importer une clé…' }));
    const dlg = await screen.findByRole('dialog');
    await user.click(within(dlg).getByRole('textbox', { name: 'Clé armorée (texte)' }));
    await user.paste(privateKey);
    expect(await within(dlg).findByText(/n’a pas de phrase de passe/)).toBeTruthy();
    expect(within(dlg).getByRole('button', { name: 'Importer' }).hasAttribute('disabled')).toBe(true);
    await user.type(within(dlg).getByLabelText('Phrase de passe'), 'une phrase longue');
    await user.type(within(dlg).getByLabelText('Confirmer la phrase de passe'), 'une phrase longue');
    await user.click(within(dlg).getByRole('button', { name: 'Importer' }));
    await waitFor(() => expect(within(ownList()).getAllByRole('listitem')).toHaveLength(2));
    expect(within(ownList()).getByText('claire@example.net')).toBeTruthy();
  });

  it('generates a pair protected by a passphrase and shows it among the keys', async () => {
    const user = await open();
    await user.click(screen.getByRole('button', { name: 'Ajouter une clé PGP' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Générer une paire…' }));
    const dlg = await screen.findByRole('dialog', { name: 'Générer une paire de clés' });
    const email = within(dlg).getByLabelText('Adresse e-mail');
    await user.clear(email);
    await user.type(email, 'nouveau@example.org');
    await user.type(within(dlg).getByLabelText('Phrase de passe'), 'court');
    expect(within(dlg).getByText('Au moins 8 caractères.')).toBeTruthy();
    await user.clear(within(dlg).getByLabelText('Phrase de passe'));
    await user.type(within(dlg).getByLabelText('Phrase de passe'), 'une phrase longue');
    await user.type(within(dlg).getByLabelText('Confirmer la phrase de passe'), 'une phrase longue');
    await user.click(within(dlg).getByRole('button', { name: 'Générer' }));
    await waitFor(() => expect(within(ownList()).getByText('nouveau@example.org')).toBeTruthy(), {
      timeout: 8000,
    });
  });

  it('exports the public key, and the private key still encrypted', async () => {
    const user = await open();
    const saved: Blob[] = [];
    vi.spyOn(URL, 'createObjectURL').mockImplementation((b) => {
      saved.push(b as Blob);
      return 'blob:x';
    });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    await user.click(screen.getByRole('button', { name: 'Actions pour noe@gmail.test' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Exporter la clé publique' }));
    await user.click(screen.getByRole('button', { name: 'Actions pour noe@gmail.test' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Exporter la clé privée (chiffrée)' }));
    const texts = await Promise.all(saved.map((b) => b.text()));
    expect(texts[0]).toContain('BEGIN PGP PUBLIC KEY BLOCK');
    expect(texts[1]).toContain('BEGIN PGP PRIVATE KEY BLOCK');
  });

  it('links a key to an account, and removes it only after asking', async () => {
    const user = await open();
    await user.click(screen.getByRole('button', { name: 'Actions pour noe@gmail.test' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Associer à un compte…' }));
    const dlg = await screen.findByRole('dialog', { name: 'Associer à un compte' });
    await user.selectOptions(within(dlg).getByRole('combobox', { name: 'Compte' }), 'Tous les comptes');
    await user.click(within(dlg).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(within(ownList()).getByText('Tous les comptes')).toBeTruthy());
    await user.click(screen.getByRole('button', { name: 'Actions pour noe@gmail.test' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Supprimer' }));
    const confirm = await screen.findByRole('alertdialog');
    await user.click(within(confirm).getByRole('button', { name: 'Supprimer' }));
    await waitFor(() => expect(screen.getByText(/Aucune clé\. Importez-en une/)).toBeTruthy());
  });
});
