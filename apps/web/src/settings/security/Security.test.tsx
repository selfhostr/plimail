import { cleanup, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { adminMock } from '../../mocks/admin.ts';
import { accounts } from '../../mocks/fixtures.ts';
import { server } from '../../mocks/server.ts';
import {
  API_TOKEN,
  PASSWORD,
  RECOVERY_CODES,
  resetSecurityMocks,
  security,
  securityHandlers,
  TOTP_CODE,
} from '../../mocks/settings/security.ts';
import { nestedDialog } from '../../test/dialogs.ts';
import { renderApp } from '../../test/renderApp.tsx';
import { setWebAuthn } from './webauthn.ts';

// This section's mock server answers before the app-wide one (which other screens share).
beforeEach(() => server.use(...securityHandlers));

beforeEach(() => {
  resetSecurityMocks();
  setWebAuthn({ supported: () => true, create: async () => ({ id: 'cred', type: 'public-key' }) });
});
afterEach(() => setWebAuthn());

async function open() {
  const user = userEvent.setup();
  await renderApp('/settings/security');
  await screen.findByRole('heading', { name: 'Connexion' });
  return user;
}

/** The API tokens and the PGP keys are behind « Avancé ». */
async function openAdvanced() {
  const user = await open();
  await user.click(screen.getByRole('button', { name: 'Avancé' }));
  return user;
}

const dialog = (name: string | RegExp) => screen.findByRole('dialog', { name });
const alertDialog = (name: string | RegExp) => screen.findByRole('alertdialog', { name });

describe('security: overview', () => {
  it('has four groups, and what few look for behind « Avancé »', async () => {
    security.isAdmin = false;
    const user = await open();
    const titles = () => screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent);
    expect(titles()).toEqual(['Connexion', 'Adresse de secours', 'Appareils connectés', 'Verrouillage']);
    await user.click(screen.getByRole('button', { name: 'Avancé' }));
    expect(titles().slice(4)).toEqual([
      "Jetons d'API",
      'Mes clés de chiffrement (PGP)',
      'Clés de mes correspondants (PGP)',
    ]);
    expect(await screen.findByText('Pas activés sur ce serveur')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Créer|Nouveau jeton|administration/ })).toBeNull();
  });
});

describe('security: API tokens', () => {
  const tokensGroup = async () =>
    (await screen.findByRole('heading', { name: "Jetons d'API" })).closest('section') as HTMLElement;

  it('leads an admin to the switch of the server, in the administration', async () => {
    const user = await openAdvanced();
    const group = await tokensGroup();
    expect(await within(group).findByText('Pas activés sur ce serveur')).toBeTruthy();
    expect(within(group).queryByRole('switch')).toBeNull();
    await user.click(within(group).getByRole('button', { name: 'Ouvrir l’administration' }));
    const toggle = await screen.findByRole('switch', { name: "Autoriser les jetons d'API sur ce serveur" });
    expect(screen.getByRole('heading', { level: 1, name: 'Services et clés' })).toBeTruthy();
    await waitFor(() => expect(toggle.closest('section')?.hasAttribute('data-found')).toBe(true));
    await user.click(toggle);
    await waitFor(() => expect(adminMock.settings.api_tokens_enabled).toBe('true'));
    await waitFor(() => expect(toggle).toHaveProperty('checked', true));
    await user.click(toggle);
    await waitFor(() => expect(adminMock.settings.api_tokens_enabled).toBe('false'));
  });

  it('creates a token behind the password and shows it once, with a copy button', async () => {
    adminMock.settings.api_tokens_enabled = 'true';
    const user = await openAdvanced();
    const group = await tokensGroup();
    await user.click(await within(group).findByRole('button', { name: 'Nouveau jeton' }));
    const d = await dialog("Nouveau jeton d'API");
    await user.type(within(d).getByRole('textbox', { name: 'Nom' }), 'Sauvegarde');
    await user.click(within(d).getByRole('checkbox', { name: 'Envoyer des mails' }));
    await user.type(within(d).getByLabelText('Mot de passe'), 'faux');
    await user.click(within(d).getByRole('button', { name: 'Créer' }));
    expect(await within(d).findByText('Mot de passe incorrect.')).toBeTruthy();
    expect(security.apiTokens).toEqual([]);

    await user.clear(within(d).getByLabelText('Mot de passe'));
    await user.type(within(d).getByLabelText('Mot de passe'), PASSWORD);
    await user.click(within(d).getByRole('button', { name: 'Créer' }));
    const shown = await dialog('Copiez votre jeton');
    expect(within(shown).getByText(API_TOKEN)).toBeTruthy();
    await user.click(within(shown).getByRole('button', { name: 'Copier le jeton' }));
    expect(await navigator.clipboard.readText()).toBe(API_TOKEN);
    await user.click(within(shown).getByRole('button', { name: "J'ai copié le jeton" }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Copiez votre jeton' })).toBeNull());
    // Gone for good: the list never holds the token.
    expect(screen.queryByText(API_TOKEN)).toBeNull();
    const list = await within(group).findByRole('list', { name: "Jetons d'API" });
    expect(within(list).getByText('Sauvegarde')).toBeTruthy();
    expect(
      within(list).getByText(/Lire les mails, Envoyer des mails · Expire le .* · Jamais utilisé/),
    ).toBeTruthy();
    expect(security.apiTokens[0]).toMatchObject({ name: 'Sauvegarde', scopes: ['mail:read', 'mail:send'] });
  });

  it('asks for the two-factor code instead when it is on', async () => {
    adminMock.settings.api_tokens_enabled = 'true';
    security.totpEnabled = true;
    const user = await openAdvanced();
    const group = await tokensGroup();
    await user.click(await within(group).findByRole('button', { name: 'Nouveau jeton' }));
    const d = await dialog("Nouveau jeton d'API");
    expect(within(d).queryByLabelText('Mot de passe')).toBeNull();
    await user.type(within(d).getByRole('textbox', { name: 'Nom' }), 'Script');
    await user.type(within(d).getByRole('textbox', { name: 'Code à 6 chiffres' }), TOTP_CODE);
    await user.click(within(d).getByRole('button', { name: 'Créer' }));
    expect(await dialog('Copiez votre jeton')).toBeTruthy();
  });

  it('revokes a token after a confirmation', async () => {
    adminMock.settings.api_tokens_enabled = 'true';
    security.apiTokens = [
      {
        id: '00000000-0000-4000-9000-000000000077',
        name: 'Vieux script',
        scopes: ['mail:read'],
        createdAt: new Date(Date.now() - 86_400_000).toISOString(),
        expiresAt: new Date(Date.now() - 1000).toISOString(),
        lastUsedAt: null,
        lastUsedIp: null,
        expired: true,
      },
    ];
    const user = await openAdvanced();
    const group = await tokensGroup();
    expect(await within(group).findByText(/Lire les mails · Expiré · Jamais utilisé/)).toBeTruthy();
    await user.click(within(group).getByRole('button', { name: "Plus d'actions : Vieux script" }));
    await user.click(await screen.findByRole('menuitem', { name: 'Révoquer' }));
    const d = await alertDialog('Révoquer « Vieux script » ?');
    await user.click(within(d).getByRole('button', { name: 'Révoquer' }));
    expect(await within(group).findByText('Aucun jeton.')).toBeTruthy();
    expect(security.apiTokens).toEqual([]);
  });
});

describe('security: log', () => {
  async function openLog() {
    const user = await open();
    await user.click(screen.getByRole('button', { name: 'Afficher : Activité du compte' }));
    return user;
  }

  it('does not list the events inline: a button opens them on a page of their own, with a way back', async () => {
    const user = await open();
    expect(screen.queryByRole('list', { name: 'Activité du compte' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Afficher : Activité du compte' }));
    expect(await screen.findByRole('list', { name: 'Activité du compte' })).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1, name: 'Activité du compte' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Connexion' })).toBeNull();
    await user.click(screen.getByRole('link', { name: 'Retour à la sécurité' }));
    expect(await screen.findByRole('heading', { name: 'Connexion' })).toBeTruthy();
    expect(screen.queryByRole('list', { name: 'Activité du compte' })).toBeNull();
  });

  it('lists the own security events, newest first, and marks the failed ones', async () => {
    await openLog();
    const list = await screen.findByRole('list', { name: 'Activité du compte' });
    const rows = within(list).getAllByRole('listitem');
    expect(rows.map((r) => r.textContent)).toEqual([
      expect.stringContaining('Connexion refusée'),
      expect.stringContaining('Connexion'),
      expect.stringContaining('Mot de passe changé'),
    ]);
    expect(within(rows[0] as HTMLElement).getByText('Échec')).toBeTruthy();
    expect(within(rows[0] as HTMLElement).getByText(/203\.0\.113\.9/)).toBeTruthy();
  });

  it('pages with before when a full page came back', async () => {
    security.events = Array.from({ length: 25 }, (_, i) => ({
      id: String(100 - i),
      type: 'login_success',
      at: new Date(Date.now() - (i + 1) * 3_600_000).toISOString(),
      ip: null,
      userAgent: null,
      success: true,
    }));
    const user = await openLog();
    const list = await screen.findByRole('list', { name: 'Activité du compte' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(20);
    await user.click(screen.getByRole('button', { name: 'Voir plus' }));
    await waitFor(() => expect(within(list).getAllByRole('listitem')).toHaveLength(25));
    expect(screen.queryByRole('button', { name: 'Voir plus' })).toBeNull();
  });
});

describe('security: password', () => {
  it('changes the password and says so', async () => {
    const user = await open();
    await user.click(screen.getByRole('button', { name: 'Changer' }));
    const d = await dialog('Changer le mot de passe');
    await user.type(within(d).getByLabelText('Mot de passe actuel'), PASSWORD);
    await user.type(within(d).getByLabelText('Nouveau mot de passe'), 'un-nouveau-mdp');
    await user.type(within(d).getByLabelText('Confirmer le nouveau mot de passe'), 'un-nouveau-mdp');
    await user.click(within(d).getByRole('button', { name: 'Changer le mot de passe' }));
    expect(await screen.findByText('Mot de passe changé.')).toBeTruthy();
    // The passkeys still open the account: they are shown, and go only if the person says so.
    const keys = await screen.findByRole('alertdialog', { name: "Retirer aussi vos clés d'accès ?" });
    expect(within(keys).getByText('Portable')).toBeTruthy();
    expect(within(keys).getByText('Clé USB')).toBeTruthy();
    expect(security.passkeys).toHaveLength(2);
    expect(within(keys).queryByRole('button', { name: 'Annuler' })).toBeNull();
    await user.click(within(keys).getByRole('button', { name: 'Retirer toutes les clés' }));
    await waitFor(() => expect(nestedDialog()).toBeNull());
    expect(security.passkeys).toEqual([]);
  });

  it('names the way to keep the passkeys for what it does', async () => {
    const user = await open();
    await user.click(screen.getByRole('button', { name: 'Changer' }));
    const d = await dialog('Changer le mot de passe');
    await user.type(within(d).getByLabelText('Mot de passe actuel'), PASSWORD);
    await user.type(within(d).getByLabelText('Nouveau mot de passe'), 'un-nouveau-mdp');
    await user.type(within(d).getByLabelText('Confirmer le nouveau mot de passe'), 'un-nouveau-mdp');
    await user.click(within(d).getByRole('button', { name: 'Changer le mot de passe' }));
    const keys = await screen.findByRole('alertdialog', { name: "Retirer aussi vos clés d'accès ?" });
    await user.click(within(keys).getByRole('button', { name: 'Garder mes clés' }));
    await waitFor(() => expect(nestedDialog()).toBeNull());
    expect(security.passkeys).toHaveLength(2);
  });

  it('asks nothing about passkeys after a password change when there is none', async () => {
    security.passkeys = [];
    const user = await open();
    await user.click(screen.getByRole('button', { name: 'Changer' }));
    const d = await dialog('Changer le mot de passe');
    await user.type(within(d).getByLabelText('Mot de passe actuel'), PASSWORD);
    await user.type(within(d).getByLabelText('Nouveau mot de passe'), 'un-nouveau-mdp');
    await user.type(within(d).getByLabelText('Confirmer le nouveau mot de passe'), 'un-nouveau-mdp');
    await user.click(within(d).getByRole('button', { name: 'Changer le mot de passe' }));
    expect(await screen.findByText('Mot de passe changé.')).toBeTruthy();
    expect(nestedDialog()).toBeNull();
  });

  it('shows the server refusal for a wrong current password and keeps the dialog open', async () => {
    const user = await open();
    await user.click(screen.getByRole('button', { name: 'Changer' }));
    const d = await dialog('Changer le mot de passe');
    await user.type(within(d).getByLabelText('Mot de passe actuel'), 'faux');
    await user.type(within(d).getByLabelText('Nouveau mot de passe'), 'un-nouveau-mdp');
    await user.type(within(d).getByLabelText('Confirmer le nouveau mot de passe'), 'un-nouveau-mdp');
    await user.click(within(d).getByRole('button', { name: 'Changer le mot de passe' }));
    expect((await within(d).findByRole('alert')).textContent).toBe('Le mot de passe actuel est faux.');
    expect(screen.queryByText('Mot de passe changé.')).toBeNull();
  });

  it('refuses a confirmation that differs, without calling the server', async () => {
    const user = await open();
    await user.click(screen.getByRole('button', { name: 'Changer' }));
    const d = await dialog('Changer le mot de passe');
    await user.type(within(d).getByLabelText('Mot de passe actuel'), PASSWORD);
    await user.type(within(d).getByLabelText('Nouveau mot de passe'), 'un-nouveau-mdp');
    await user.type(within(d).getByLabelText('Confirmer le nouveau mot de passe'), 'autre');
    expect(within(d).getByText('Les deux mots de passe ne sont pas identiques.')).toBeTruthy();
    expect(within(d).getByRole('button', { name: 'Changer le mot de passe' })).toHaveProperty(
      'disabled',
      true,
    );
  });

  it('shows the policy refusal of the server', async () => {
    const user = await open();
    await user.click(screen.getByRole('button', { name: 'Changer' }));
    const d = await dialog('Changer le mot de passe');
    await user.type(within(d).getByLabelText('Mot de passe actuel'), PASSWORD);
    await user.type(within(d).getByLabelText('Nouveau mot de passe'), 'court');
    await user.type(within(d).getByLabelText('Confirmer le nouveau mot de passe'), 'court');
    await user.click(within(d).getByRole('button', { name: 'Changer le mot de passe' }));
    expect((await within(d).findByRole('alert')).textContent).toContain(
      'Le mot de passe doit faire au moins 8 caractères.',
    );
  });

  it('says so when the account has no password', async () => {
    security.hasPassword = false;
    await open();
    expect(await screen.findByText(/se connecte sans mot de passe/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Changer' })).toBeNull();
  });
});

describe('security: two-factor', () => {
  async function startSetup() {
    const user = await open();
    await user.click(await screen.findByRole('button', { name: 'Activer' }));
    const d = await dialog('Activer la double authentification');
    return { user, d };
  }

  it('shows the QR code and the secret, refuses a wrong code, accepts the right one', async () => {
    const { user, d } = await startSetup();
    const img = await within(d).findByRole('img', { name: /Code QR/ });
    expect(img.getAttribute('src')?.startsWith('data:image/png')).toBe(true);
    expect(within(d).getByText('JBSWY3DPEHPK3PXP')).toBeTruthy();
    await user.type(within(d).getByLabelText('Code à 6 chiffres'), '000000');
    // The code alone is not enough: the password too.
    expect(within(d).getByRole('button', { name: 'Activer' }).hasAttribute('disabled')).toBe(true);
    await user.type(within(d).getByLabelText('Mot de passe'), PASSWORD);
    await user.click(within(d).getByRole('button', { name: 'Activer' }));
    expect((await within(d).findByRole('alert')).textContent).toContain("Ce code n'est pas bon");
    expect(security.totpEnabled).toBe(false);
    await user.clear(within(d).getByLabelText('Code à 6 chiffres'));
    await user.type(within(d).getByLabelText('Code à 6 chiffres'), TOTP_CODE);
    await user.click(within(d).getByRole('button', { name: 'Activer' }));
    // The set of the new authenticator is shown right away, this once.
    const shown = await dialog('Vos codes de secours');
    const codes = within(within(shown).getByRole('list', { name: 'Codes de secours' }))
      .getAllByRole('listitem')
      .map((li) => li.textContent);
    expect(codes).toEqual(RECOVERY_CODES);
    await user.click(within(shown).getByRole('button', { name: "J'ai noté mes codes" }));
    expect(await screen.findByText('Activée')).toBeTruthy();
    expect(nestedDialog()).toBeNull();
    expect(security.calls.cancelled).toBe(0);
  });

  it('does not draw a QR code that is not a data:image URL, but still shows the secret', async () => {
    security.qrCode = 'https://tracker.example/qr.png';
    const { d } = await startSetup();
    expect(await within(d).findByText('JBSWY3DPEHPK3PXP')).toBeTruthy();
    expect(within(d).queryByRole('img')).toBeNull();
  });

  it('cancels the pending setup on the server when the dialog is closed', async () => {
    const { user, d } = await startSetup();
    await within(d).findByRole('img', { name: /Code QR/ });
    await user.click(within(d).getByRole('button', { name: 'Annuler' }));
    await waitFor(() => expect(security.calls.cancelled).toBe(1));
    expect(security.totpEnabled).toBe(false);
  });

  it('copies the secret', async () => {
    const { user, d } = await startSetup();
    await user.click(await within(d).findByRole('button', { name: 'Copier la clé' }));
    expect(await within(d).findByRole('button', { name: 'Copié' })).toBeTruthy();
    expect(await navigator.clipboard.readText()).toBe('JBSWY3DPEHPK3PXP');
  });

  it('turns it off only after a confirmation with the password', async () => {
    security.totpEnabled = true;
    const user = await open();
    await user.click(await screen.findByRole('button', { name: 'Désactiver' }));
    const d = await alertDialog('Désactiver la double authentification ?');
    await user.click(within(d).getByRole('button', { name: 'Annuler' }));
    expect(security.totpEnabled).toBe(true);

    await user.click(screen.getByRole('button', { name: 'Désactiver' }));
    const d2 = await alertDialog('Désactiver la double authentification ?');
    const codeField = within(d2).getByLabelText("Code de l'application ou code de secours");
    await user.type(within(d2).getByLabelText('Mot de passe'), 'faux');
    // Without the code the button stays off: the password alone does not turn it off.
    expect(within(d2).getByRole('button', { name: 'Désactiver' }).hasAttribute('disabled')).toBe(true);
    await user.type(codeField, TOTP_CODE);
    await user.click(within(d2).getByRole('button', { name: 'Désactiver' }));
    expect((await within(d2).findByRole('alert')).textContent).toBe('Mot de passe incorrect.');
    expect(security.totpEnabled).toBe(true);

    await user.clear(within(d2).getByLabelText('Mot de passe'));
    await user.type(within(d2).getByLabelText('Mot de passe'), PASSWORD);
    await user.clear(codeField);
    await user.type(codeField, '000000');
    await user.click(within(d2).getByRole('button', { name: 'Désactiver' }));
    expect((await within(d2).findByRole('alert')).textContent).toBe("Ce code n'est pas bon.");
    expect(security.totpEnabled).toBe(true);

    await user.clear(codeField);
    await user.type(codeField, RECOVERY_CODES[0] as string);
    await user.click(within(d2).getByRole('button', { name: 'Désactiver' }));
    expect(await screen.findByText('Désactivée')).toBeTruthy();
    expect(security.totpEnabled).toBe(false);
  });
});

describe('security: recovery codes', () => {
  it('shows new codes once, with copy and a .txt download', async () => {
    security.totpEnabled = true;
    const createObjectURL = vi.fn(() => 'blob:codes');
    const revokeObjectURL = vi.fn();
    Object.assign(URL, { createObjectURL, revokeObjectURL });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const user = await open();
    expect(await screen.findByText('7 restants')).toBeTruthy();
    await user.click(await screen.findByRole('button', { name: 'Régénérer' }));
    const d = await dialog('Régénérer les codes de secours');
    await user.type(within(d).getByLabelText('Mot de passe'), PASSWORD);
    await user.click(within(d).getByRole('button', { name: 'Régénérer' }));
    const shown = await dialog('Vos codes de secours');
    const codes = within(within(shown).getByRole('list', { name: 'Codes de secours' }))
      .getAllByRole('listitem')
      .map((li) => li.textContent);
    expect(codes).toEqual(RECOVERY_CODES);
    await user.click(within(shown).getByRole('button', { name: 'Télécharger (.txt)' }));
    const blob = (createObjectURL.mock.calls[0] as unknown as [Blob])[0];
    expect(await blob.text()).toBe(`${RECOVERY_CODES.join('\n')}\n`);
    expect(click).toHaveBeenCalled();
    await user.click(within(shown).getByRole('button', { name: 'Copier' }));
    expect(await navigator.clipboard.readText()).toContain(RECOVERY_CODES[0] as string);
    await user.click(within(shown).getByRole('button', { name: "J'ai noté mes codes" }));
    await waitFor(() => expect(nestedDialog()).toBeNull());
    click.mockRestore();
  });

  it('says it is not available when the server has no such route', async () => {
    security.totpEnabled = true;
    security.recoveryRoute = false;
    const user = await open();
    await user.click(await screen.findByRole('button', { name: 'Régénérer' }));
    const d = await dialog('Régénérer les codes de secours');
    await user.type(within(d).getByLabelText('Mot de passe'), PASSWORD);
    await user.click(within(d).getByRole('button', { name: 'Régénérer' }));
    expect((await within(d).findByRole('alert')).textContent).toBe('Pas encore disponible sur ce serveur.');
  });
});

describe('security: passkeys', () => {
  it('lists the passkeys with their details', async () => {
    await open();
    const list = await screen.findByRole('list', { name: "Clés d'accès" });
    const rows = within(list).getAllByRole('listitem');
    expect(rows).toHaveLength(2);
    expect(rows[0]?.textContent).toContain('Portable');
    expect(rows[0]?.textContent).toMatch(/Utilisée il y a/);
    expect(rows[1]?.textContent).toContain('Jamais utilisée');
  });

  it('adds a passkey: password, then the browser, then the server', async () => {
    const create = vi.fn(async () => ({ id: 'cred', type: 'public-key' }));
    setWebAuthn({ supported: () => true, create });
    const user = await open();
    await screen.findByRole('list', { name: "Clés d'accès" });
    await user.click(screen.getByRole('button', { name: 'Ajouter' }));
    const d = await dialog("Ajouter une clé d'accès");
    await user.type(within(d).getByLabelText('Mot de passe'), PASSWORD);
    await user.type(within(d).getByLabelText('Nom'), 'Mon téléphone');
    await user.click(within(d).getByRole('button', { name: 'Continuer' }));
    expect(await screen.findByText('Mon téléphone', { selector: 'span' })).toBeTruthy();
    // The browser got every key of the server's options, not only the challenge.
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ challenge: 'Y2hhbGxlbmdl', rp: { name: 'Plimail', id: 'plimail.test' } }),
    );
    expect(security.lastPasskeyName).toBe('Mon téléphone');
  });

  it('refuses a wrong password without calling the browser', async () => {
    const create = vi.fn();
    setWebAuthn({ supported: () => true, create });
    const user = await open();
    await screen.findByRole('list', { name: "Clés d'accès" });
    await user.click(screen.getByRole('button', { name: 'Ajouter' }));
    const d = await dialog("Ajouter une clé d'accès");
    await user.type(within(d).getByLabelText('Mot de passe'), 'faux');
    await user.click(within(d).getByRole('button', { name: 'Continuer' }));
    expect((await within(d).findByRole('alert')).textContent).toBe('Mot de passe incorrect.');
    expect(create).not.toHaveBeenCalled();
  });

  it('says so when the user cancels in the browser', async () => {
    setWebAuthn({
      supported: () => true,
      create: async () => {
        throw new DOMException('cancelled', 'NotAllowedError');
      },
    });
    const user = await open();
    await screen.findByRole('list', { name: "Clés d'accès" });
    await user.click(screen.getByRole('button', { name: 'Ajouter' }));
    const d = await dialog("Ajouter une clé d'accès");
    await user.type(within(d).getByLabelText('Mot de passe'), PASSWORD);
    await user.click(within(d).getByRole('button', { name: 'Continuer' }));
    expect((await within(d).findByRole('alert')).textContent).toBe('Ajout annulé ou expiré.');
    expect(security.passkeys).toHaveLength(2);
  });

  it('says so when the browser has no WebAuthn JSON API', async () => {
    setWebAuthn({ supported: () => false, create: async () => null });
    await open();
    expect(await screen.findByText(/Ce navigateur ne sait pas créer de clé d'accès/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Ajouter' })).toHaveProperty('disabled', true);
  });

  it('gives the reason when the server cannot do passkeys', async () => {
    security.passkeyStatus = { available: false, reason: 'insecure' };
    await open();
    expect(await screen.findByText("Les clés d'accès demandent une connexion HTTPS.")).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Ajouter' })).toHaveProperty('disabled', true);
  });

  it('renames a passkey', async () => {
    const user = await open();
    await user.click(await screen.findByRole('button', { name: "Plus d'actions : Portable" }));
    await user.click(await screen.findByRole('menuitem', { name: 'Renommer' }));
    const d = await dialog("Renommer la clé d'accès");
    await user.clear(within(d).getByLabelText('Nom'));
    await user.type(within(d).getByLabelText('Nom'), 'Bureau');
    await user.click(within(d).getByRole('button', { name: 'Enregistrer' }));
    expect(await screen.findByText('Bureau', { selector: 'span' })).toBeTruthy();
  });

  it('removes a passkey only after a confirmation with the password', async () => {
    const user = await open();
    await user.click(await screen.findByRole('button', { name: "Plus d'actions : Clé USB" }));
    await user.click(await screen.findByRole('menuitem', { name: 'Supprimer' }));
    const d = await alertDialog('Supprimer « Clé USB » ?');
    await user.click(within(d).getByRole('button', { name: 'Annuler' }));
    expect(security.passkeys).toHaveLength(2);

    await user.click(screen.getByRole('button', { name: "Plus d'actions : Clé USB" }));
    await user.click(await screen.findByRole('menuitem', { name: 'Supprimer' }));
    const d2 = await alertDialog('Supprimer « Clé USB » ?');
    await user.type(within(d2).getByLabelText('Mot de passe'), 'faux');
    await user.click(within(d2).getByRole('button', { name: 'Supprimer' }));
    expect((await within(d2).findByRole('alert')).textContent).toBe('Mot de passe incorrect.');
    expect(security.passkeys).toHaveLength(2);
    await user.clear(within(d2).getByLabelText('Mot de passe'));
    await user.type(within(d2).getByLabelText('Mot de passe'), PASSWORD);
    await user.click(within(d2).getByRole('button', { name: 'Supprimer' }));
    await waitFor(() => expect(screen.queryByText('Clé USB')).toBeNull());
    expect(security.passkeys).toHaveLength(1);
  });
});

describe('security: sessions', () => {
  it('lists the sessions with a readable device, the current one first and without a menu', async () => {
    await open();
    const list = await screen.findByRole('list', { name: 'Navigateurs connectés' });
    const rows = within(list).getAllByRole('listitem');
    expect(rows.map((r) => r.textContent)).toEqual([
      expect.stringContaining('Firefox sur Linux'),
      expect.stringContaining('Safari sur iOS'),
      expect.stringContaining('Chrome sur Windows'),
    ]);
    expect(within(rows[0] as HTMLElement).getByText('Cet appareil')).toBeTruthy();
    expect(within(rows[0] as HTMLElement).queryByRole('button')).toBeNull();
  });

  it('shows the first three, then all of them on demand', async () => {
    const one = security.sessions[1] as (typeof security.sessions)[number];
    security.sessions = [...security.sessions, { ...one, id: 's-4' }, { ...one, id: 's-5' }];
    const user = await open();
    const list = await screen.findByRole('list', { name: 'Navigateurs connectés' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(3);
    await user.click(screen.getByRole('button', { name: 'Afficher tout (5)' }));
    expect(within(list).getAllByRole('listitem')).toHaveLength(5);
  });

  it('revokes one session after a confirmation', async () => {
    const user = await open();
    await user.click(await screen.findByRole('button', { name: "Plus d'actions : Safari sur iOS" }));
    await user.click(await screen.findByRole('menuitem', { name: 'Déconnecter' }));
    const d = await alertDialog('Déconnecter « Safari sur iOS » ?');
    await user.click(within(d).getByRole('button', { name: 'Annuler' }));
    expect(security.sessions).toHaveLength(3);

    await user.click(screen.getByRole('button', { name: "Plus d'actions : Safari sur iOS" }));
    await user.click(await screen.findByRole('menuitem', { name: 'Déconnecter' }));
    const d2 = await alertDialog('Déconnecter « Safari sur iOS » ?');
    await user.click(within(d2).getByRole('button', { name: 'Déconnecter' }));
    await waitFor(() => expect(screen.queryByText(/Safari sur iOS/)).toBeNull());
    expect(security.sessions.map((s) => s.id)).toEqual(['s-current', 's-laptop']);
  });

  it('says the session is gone when the server does not know it any more', async () => {
    const user = await open();
    await user.click(await screen.findByRole('button', { name: "Plus d'actions : Safari sur iOS" }));
    await user.click(await screen.findByRole('menuitem', { name: 'Déconnecter' }));
    const d = await alertDialog('Déconnecter « Safari sur iOS » ?');
    security.sessions = security.sessions.filter((s) => s.id !== 's-phone');
    await user.click(within(d).getByRole('button', { name: 'Déconnecter' }));
    expect((await within(d).findByRole('alert')).textContent).toBe("Cette session n'existe plus.");
  });

  it.each([
    [true, 1],
    [false, 0],
  ])('says that the API tokens stay, to who has some (%s)', async (has, times) => {
    if (has) {
      adminMock.settings.api_tokens_enabled = 'true';
      security.apiTokens = [
        {
          id: '00000000-0000-4000-9000-000000000078',
          name: 'Script',
          scopes: ['mail:read'],
          createdAt: new Date().toISOString(),
          expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
          lastUsedAt: null,
          lastUsedIp: null,
          expired: false,
        },
      ];
    }
    const user = await open();
    await user.click(await screen.findByRole('button', { name: 'Déconnecter les autres appareils' }));
    const d = await alertDialog('Déconnecter tous les autres appareils ?');
    expect(d.textContent).toContain('les applications mobiles devront se reconnecter');
    if (has) await within(d).findByText(/Vos jetons d'API restent valables/);
    expect(within(d).queryAllByText(/Vos jetons d'API restent valables/)).toHaveLength(times);
  });

  it('shows what still acts for the user, and nothing when there is nothing', async () => {
    await open();
    expect(screen.queryByRole('list', { name: 'Ce qui agit encore pour vous' })).toBeNull();
    cleanup();
    security.stillActing = [{ kind: 'forward', name: 'Copie', target: 'eve@else.example' }];
    await open();
    const list = await screen.findByRole('list', { name: 'Ce qui agit encore pour vous' });
    expect(list.textContent).toContain('Copie · eve@else.example');
    expect(within(list).getByRole('button', { name: 'Voir : Transfert, Copie' })).toBeTruthy();
  });

  it('signs out all the other sessions after a confirmation', async () => {
    const user = await open();
    await user.click(await screen.findByRole('button', { name: 'Déconnecter les autres appareils' }));
    const d = await alertDialog('Déconnecter tous les autres appareils ?');
    await user.click(within(d).getByRole('button', { name: 'Annuler' }));
    expect(security.sessions).toHaveLength(3);
    await user.click(screen.getByRole('button', { name: 'Déconnecter les autres appareils' }));
    const d2 = await alertDialog('Déconnecter tous les autres appareils ?');
    await user.click(within(d2).getByRole('button', { name: 'Déconnecter les autres appareils' }));
    await waitFor(() => expect(security.sessions).toHaveLength(1));
    await waitFor(() => expect(screen.queryByText(/Safari sur iOS/)).toBeNull());
    expect(screen.queryByRole('button', { name: 'Déconnecter les autres appareils' })).toBeNull();
  });
});

describe('security: mobile apps', () => {
  it('lists the devices with their platform and revokes one after a confirmation', async () => {
    const user = await open();
    const list = await screen.findByRole('list', { name: 'Applications mobiles' });
    expect(
      within(list)
        .getAllByRole('listitem')
        .map((r) => r.textContent),
    ).toEqual([expect.stringContaining('Pixel 9')]);
    expect(within(list).getByText(/Android · 198\.51\.100\.7 · Utilisée/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: "Plus d'actions : Pixel 9" }));
    await user.click(await screen.findByRole('menuitem', { name: 'Déconnecter' }));
    const d = await alertDialog('Déconnecter « Pixel 9 » ?');
    await user.click(within(d).getByRole('button', { name: 'Déconnecter' }));
    await waitFor(() => expect(screen.queryByText('Pixel 9')).toBeNull());
    expect(security.devices).toEqual([]);
  });

  it('says the device is gone when the server does not know it any more', async () => {
    const user = await open();
    await user.click(await screen.findByRole('button', { name: "Plus d'actions : Pixel 9" }));
    await user.click(await screen.findByRole('menuitem', { name: 'Déconnecter' }));
    const d = await alertDialog('Déconnecter « Pixel 9 » ?');
    security.devices = [];
    await user.click(within(d).getByRole('button', { name: 'Déconnecter' }));
    expect((await within(d).findByRole('alert')).textContent).toBe("Cet appareil n'est plus connecté.");
  });
});

describe('security: recovery address', () => {
  const group = async () =>
    (await screen.findByRole('heading', { name: 'Adresse de secours' })).closest('section') as HTMLElement;

  it('says what it is for and offers to add one when there is none', async () => {
    await open();
    const g = await group();
    expect(
      within(g).getByText(
        'Pour retrouver votre compte si vous perdez votre mot de passe, et vous prévenir d’un changement important. Choisissez une adresse que vous pouvez ouvrir sans Plimail.',
      ),
    ).toBeTruthy();
    expect(await within(g).findByText('Aucune adresse de secours.')).toBeTruthy();
    expect(within(g).queryByRole('button', { name: 'Retirer l’adresse' })).toBeNull();
  });

  it('adds an address behind the password: a link goes out and the address waits for it', async () => {
    const user = await open();
    const g = await group();
    await user.click(await within(g).findByRole('button', { name: 'Ajouter une adresse' }));
    const d = await dialog('Ajouter une adresse de secours');
    const send = within(d).getByRole('button', { name: 'Envoyer le lien' });
    expect(send).toHaveProperty('disabled', true);
    await user.type(within(d).getByLabelText('Adresse e-mail'), 'Moi@Exemple.org');
    await user.type(within(d).getByLabelText('Mot de passe'), 'faux');
    await user.click(send);
    expect((await within(d).findByRole('alert')).textContent).toBe('Le mot de passe est faux.');
    expect(security.links).toEqual([]);

    await user.clear(within(d).getByLabelText('Mot de passe'));
    await user.type(within(d).getByLabelText('Mot de passe'), PASSWORD);
    await user.click(send);
    await waitFor(() => expect(nestedDialog()).toBeNull());
    expect(security.links).toEqual(['moi@exemple.org']);
    // Nothing is active yet: the address in force is still none.
    expect(await within(g).findByText('En attente : ouvrez le lien envoyé à moi@exemple.org.')).toBeTruthy();
    expect(within(g).getByText('Aucune adresse de secours.')).toBeTruthy();
    expect(screen.getByText(/Lien envoyé à moi@exemple.org/)).toBeTruthy();
  });

  it('shows the active address, then changes it behind the password', async () => {
    security.recoveryEmail = 'ancienne@exemple.org';
    const user = await open();
    const g = await group();
    expect(await within(g).findByText('ancienne@exemple.org')).toBeTruthy();
    await user.click(within(g).getByRole('button', { name: 'Changer l’adresse' }));
    const d = await dialog('Changer l’adresse de secours');
    await user.type(within(d).getByLabelText('Adresse e-mail'), 'ancienne@exemple.org');
    expect(within(d).getByText('C’est déjà votre adresse de secours.')).toBeTruthy();
    expect(within(d).getByRole('button', { name: 'Envoyer le lien' })).toHaveProperty('disabled', true);
    await user.clear(within(d).getByLabelText('Adresse e-mail'));
    await user.type(within(d).getByLabelText('Adresse e-mail'), 'nouvelle@exemple.org');
    await user.type(within(d).getByLabelText('Mot de passe'), PASSWORD);
    await user.click(within(d).getByRole('button', { name: 'Envoyer le lien' }));
    await waitFor(() => expect(security.pendingEmail).toBe('nouvelle@exemple.org'));
    // The old one stays in force until the link is opened.
    expect(
      await within(g).findByText('En attente : ouvrez le lien envoyé à nouvelle@exemple.org.'),
    ).toBeTruthy();
    expect(security.recoveryEmail).toBe('ancienne@exemple.org');
  });

  it('warns, without refusing, about an address that is a mailbox of this Plimail', async () => {
    const user = await open();
    const g = await group();
    await user.click(await within(g).findByRole('button', { name: 'Ajouter une adresse' }));
    const d = await dialog('Ajouter une adresse de secours');
    // The mock account list holds noe@example.com among others.
    const own = accounts[0]?.email_address ?? '';
    expect(own).not.toBe('');
    await user.type(within(d).getByLabelText('Adresse e-mail'), own);
    expect(await within(d).findByText(/boîte connectée à ce Plimail/)).toBeTruthy();
    await user.type(within(d).getByLabelText('Mot de passe'), PASSWORD);
    expect(within(d).getByRole('button', { name: 'Envoyer le lien' })).toHaveProperty('disabled', false);
  });

  it('sends the link again behind the password, and cancels the change without asking for it', async () => {
    security.recoveryEmail = 'ancienne@exemple.org';
    security.pendingEmail = 'nouvelle@exemple.org';
    const user = await open();
    const g = await group();
    await user.click(await within(g).findByRole('button', { name: 'Renvoyer le lien' }));
    const d = await dialog('Renvoyer le lien');
    expect((within(d).getByLabelText('Adresse e-mail') as HTMLInputElement).value).toBe(
      'nouvelle@exemple.org',
    );
    await user.type(within(d).getByLabelText('Mot de passe'), PASSWORD);
    await user.click(within(d).getByRole('button', { name: 'Envoyer le lien' }));
    await waitFor(() => expect(security.links).toEqual(['nouvelle@exemple.org']));
    await user.click(await within(g).findByRole('button', { name: 'Annuler l’ajout' }));
    await waitFor(() => expect(security.pendingEmail).toBeNull());
    expect(security.recoveryEmail).toBe('ancienne@exemple.org');
    expect(await screen.findByText('Ajout annulé.')).toBeTruthy();
    expect(within(g).queryByText(/En attente/)).toBeNull();
  });

  it('removes the address only after a confirmation with the password', async () => {
    security.recoveryEmail = 'ancienne@exemple.org';
    const user = await open();
    const g = await group();
    await user.click(await within(g).findByRole('button', { name: 'Retirer l’adresse' }));
    const d = await alertDialog('Retirer l’adresse de secours ?');
    const confirm = within(d).getByRole('button', { name: 'Retirer' });
    expect(confirm).toHaveProperty('disabled', true);
    await user.type(within(d).getByLabelText('Mot de passe'), 'faux');
    await user.click(confirm);
    expect((await within(d).findByRole('alert')).textContent).toBe('Le mot de passe est faux.');
    expect(security.recoveryEmail).toBe('ancienne@exemple.org');
    await user.clear(within(d).getByLabelText('Mot de passe'));
    await user.type(within(d).getByLabelText('Mot de passe'), PASSWORD);
    await user.click(confirm);
    await waitFor(() => expect(security.recoveryEmail).toBeNull());
    expect(await within(g).findByText('Aucune adresse de secours.')).toBeTruthy();
    expect(await screen.findByText('Adresse de secours retirée.')).toBeTruthy();
  });

  it.each([
    [
      'the server cannot send mail',
      { mailOff: true },
      'Ce serveur ne peut pas envoyer d’e-mails pour le moment',
    ],
    [
      'five links an hour are used up',
      { linksUsedUp: true },
      'Vous avez demandé beaucoup de liens. Réessayez dans une heure.',
    ],
    ['the confirmation mail fails', { mailBroken: true }, 'Le lien n’a pas pu être envoyé.'],
  ])('says calmly when %s, and keeps the dialog open', async (_why, state, text) => {
    Object.assign(security, state);
    const user = await open();
    const g = await group();
    await user.click(await within(g).findByRole('button', { name: 'Ajouter une adresse' }));
    const d = await dialog('Ajouter une adresse de secours');
    await user.type(within(d).getByLabelText('Adresse e-mail'), 'moi@exemple.org');
    await user.type(within(d).getByLabelText('Mot de passe'), PASSWORD);
    await user.click(within(d).getByRole('button', { name: 'Envoyer le lien' }));
    expect((await within(d).findByRole('alert')).textContent).toContain(text);
    expect(security.pendingEmail).toBeNull();
  });

  it('says so when the address is refused as not valid', async () => {
    const user = await open();
    const g = await group();
    await user.click(await within(g).findByRole('button', { name: 'Ajouter une adresse' }));
    const d = await dialog('Ajouter une adresse de secours');
    await user.type(within(d).getByLabelText('Adresse e-mail'), 'a@b.c');
    await user.type(within(d).getByLabelText('Mot de passe'), PASSWORD);
    // Passes the light check of the form; the mock's rule is the server's.
    server.use(
      http.patch('*/api/auth/profile/recovery-email', () =>
        HttpResponse.json({ error: 'Invalid email address' }, { status: 400 }),
      ),
    );
    await user.click(within(d).getByRole('button', { name: 'Envoyer le lien' }));
    expect((await within(d).findByRole('alert')).textContent).toBe(
      'Cette adresse ne semble pas valide. Vérifiez-la.',
    );
  });

  it('says it needs a passkey for an account without a password', async () => {
    security.hasPassword = false;
    const user = await open();
    const g = await group();
    await user.click(await within(g).findByRole('button', { name: 'Ajouter une adresse' }));
    const d = await dialog('Ajouter une adresse de secours');
    expect(within(d).queryByLabelText('Mot de passe')).toBeNull();
    expect(within(d).getByText(/se connecte sans mot de passe/)).toBeTruthy();
  });

  it('shows the reminder to someone without an address, dismissable, and never over the security page', async () => {
    const user = userEvent.setup();
    await renderApp('/mail');
    const bar = await screen.findByRole('region', { name: 'Adresse de secours' });
    expect(within(bar).getByText(/Ajoutez une adresse de secours/)).toBeTruthy();
    expect(within(bar).getByRole('link', { name: 'Ajouter' }).getAttribute('href')).toBe(
      '/settings/security',
    );
    await user.click(within(bar).getByRole('button', { name: 'Plus tard' }));
    expect(screen.queryByRole('region', { name: 'Adresse de secours' })).toBeNull();
    expect(Object.keys(localStorage).some((key) => key.startsWith('plimail.recoveryReminder.'))).toBe(true);
  });

  it('does not remind anyone on a server without a system email: nothing would go there', async () => {
    security.mailOff = true;
    await renderApp('/mail');
    await screen.findByRole('main');
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(screen.queryByRole('region', { name: 'Adresse de secours' })).toBeNull();
  });

  it('does not remind someone who has an address or waits for a link', async () => {
    security.pendingEmail = 'nouvelle@exemple.org';
    await renderApp('/mail');
    await screen.findByRole('main');
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(screen.queryByRole('region', { name: 'Adresse de secours' })).toBeNull();
  });
});
