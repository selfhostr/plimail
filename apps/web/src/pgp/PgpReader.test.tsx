import '../test/pgpRealm.ts';
import { cleanup, configure, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { accounts } from '../mocks/fixtures.ts';
import { ANN_FINGERPRINT } from '../mocks/pgpKeys.ts';
import { ENCRYPTED, SAFETY_FOLDER, SIGNED, TAMPERED, UNKNOWN_SIGNER } from '../mocks/safetyFixtures.ts';
import { server } from '../mocks/server.ts';
import { pgpHandlers, resetPgpMocks } from '../mocks/settings/pgp.ts';
import { renderApp } from '../test/renderApp.tsx';
import { forgetUnlockedKeys } from './session.ts';

configure({ asyncUtilTimeout: 8000 });

const selfhostr = accounts[1]?.id as string;
const open = (message: string) => renderApp(`/mail/${selfhostr}/${SAFETY_FOLDER}?m=${message}`);
/** While a dialog is open the page behind it is hidden from the accessibility tree: wait for it to come back. */
const readingAfter = () => screen.findByRole('region', { name: 'Lecture' });

beforeEach(() => {
  resetPgpMocks();
  forgetUnlockedKeys();
  server.use(...pgpHandlers);
});
afterEach(() => forgetUnlockedKeys());

const signs = async (name: RegExp) => within(await readingAfter()).findByRole('button', { name });

describe('a signed message', () => {
  it('says the signature is valid when the sender’s key is in the keyring', async () => {
    await open(SIGNED);
    const button = await signs(/Signature valide/);
    expect(button.textContent).not.toContain('clé vérifiée');
    await userEvent.click(button);
    expect(await screen.findByText('La signature de ann@example.org correspond au contenu.')).toBeTruthy();
  });

  it('says so when the user verified that key', async () => {
    await fetch(`/api/pgp/keyring/${ANN_FINGERPRINT}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ verified: true }),
    });
    await open(SIGNED);
    expect(await signs(/Signature valide, clé vérifiée/)).toBeTruthy();
  });

  it('says the signature is unknown when no key of the sender is known', async () => {
    await open(UNKNOWN_SIGNER);
    await userEvent.click(await signs(/Signature inconnue/));
    expect(await screen.findByText(/n’est pas dans votre trousseau/)).toBeTruthy();
  });

  it('says loudly when the text no longer matches its signature', async () => {
    await open(TAMPERED);
    await userEvent.click(await signs(/Signature invalide/));
    expect(await screen.findByText(/le message a pu être modifié/)).toBeTruthy();
  });
});

describe('an encrypted message', () => {
  it('offers to unlock, refuses a wrong passphrase, then shows the text and the files', async () => {
    const user = userEvent.setup();
    await open(ENCRYPTED);
    await signs(/Chiffré/);
    const card = await within(await readingAfter()).findByText('Ce message est chiffré avec OpenPGP.');
    expect(card).toBeTruthy();
    // the ciphertext is never shown as the message
    expect((await readingAfter()).textContent).not.toContain('BEGIN PGP MESSAGE');
    await user.click(
      await within(await readingAfter()).findByRole('button', { name: 'Déverrouiller et lire' }),
    );
    const dialog = await screen.findByRole('dialog', { name: 'Déverrouiller la clé' });
    await user.type(within(dialog).getByLabelText('Phrase de passe de la clé'), 'pas la bonne');
    await user.click(within(dialog).getByRole('button', { name: 'Déverrouiller' }));
    expect(await within(dialog).findByText('Cette phrase de passe n’ouvre pas la clé.')).toBeTruthy();
    await user.clear(within(dialog).getByLabelText('Phrase de passe de la clé'));
    await user.type(within(dialog).getByLabelText('Phrase de passe de la clé'), 'plimail-demo');
    await user.click(within(dialog).getByRole('button', { name: 'Déverrouiller' }));
    expect(
      await within(await readingAfter()).findByText(/Le rapport de sécurité est en pièce jointe/),
    ).toBeTruthy();
    expect(await signs(/Chiffré et signé/)).toBeTruthy();
    expect(within(await readingAfter()).getByRole('link', { name: /empreintes\.txt/ })).toBeTruthy();
    // only text reaches the page
    expect((await readingAfter()).querySelector('iframe')).toBeNull();
  });

  it('reads at once with a key this tab already unlocked', async () => {
    const user = userEvent.setup();
    await open(ENCRYPTED);
    await user.click(
      await within(await readingAfter()).findByRole('button', { name: 'Déverrouiller et lire' }),
    );
    const dialog = await screen.findByRole('dialog', { name: 'Déverrouiller la clé' });
    await user.type(within(dialog).getByLabelText('Phrase de passe de la clé'), 'plimail-demo');
    await user.click(within(dialog).getByRole('button', { name: 'Déverrouiller' }));
    await within(await readingAfter()).findByText(/Le rapport de sécurité/);
    cleanup();
    await open(ENCRYPTED);
    expect(await within(await readingAfter()).findByText(/Le rapport de sécurité/)).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('says none of the user’s keys fits when it was written for another', async () => {
    const { keys } = (await (await fetch('/api/pgp/keys')).json()) as { keys: { id: string }[] };
    await fetch(`/api/pgp/keys/${keys[0]?.id}`, { method: 'DELETE' });
    await open(ENCRYPTED);
    expect(
      await within(await readingAfter()).findByText('Aucune de vos clés ne correspond à ce message.'),
    ).toBeTruthy();
    expect(within(await readingAfter()).queryByRole('button', { name: 'Déverrouiller et lire' })).toBeNull();
  });

  it('keeps the plaintext out of the query cache', async () => {
    const user = userEvent.setup();
    const { queryClient } = await open(ENCRYPTED);
    await user.click(
      await within(await readingAfter()).findByRole('button', { name: 'Déverrouiller et lire' }),
    );
    const dialog = await screen.findByRole('dialog', { name: 'Déverrouiller la clé' });
    await user.type(within(dialog).getByLabelText('Phrase de passe de la clé'), 'plimail-demo');
    await user.click(within(dialog).getByRole('button', { name: 'Déverrouiller' }));
    await within(await readingAfter()).findByText(/Le rapport de sécurité/);
    await waitFor(() =>
      expect(
        JSON.stringify(
          queryClient
            .getQueryCache()
            .getAll()
            .map((q) => q.state.data),
        ),
      ).toBeTruthy(),
    );
    const cached = JSON.stringify(
      queryClient
        .getQueryCache()
        .getAll()
        .map((q) => (q.queryKey[0] === 'pgp.raw' ? null : q.state.data)),
    );
    expect(cached).not.toContain('Le rapport de sécurité');
  });
});
