import { screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { beforeEach, describe, expect, it } from 'vitest';
import * as fx from '../../mocks/fixtures.ts';
import { server } from '../../mocks/server.ts';
import {
  blockedState,
  MOCK_PASSWORD,
  resetRulesMocks,
  rulesHandlers,
  rulesState,
  sieveSaves,
  sieveState,
} from '../../mocks/settings/rules.ts';
import { setRuleSeed } from '../../screens/mail/actions/ruleSeed.ts';
import { renderApp } from '../../test/renderApp.tsx';

// This section's mock server answers before the app-wide one (which other screens share).
beforeEach(() => server.use(...rulesHandlers));

beforeEach(() => {
  resetRulesMocks();
});

type User = ReturnType<typeof userEvent.setup>;

async function open() {
  const user = userEvent.setup();
  await renderApp('/settings/rules');
  const rules = await screen.findByRole('region', { name: 'Règles de Plimail' });
  await within(rules).findByText('Newsletters');
  return { user, rules };
}

async function menu(user: User, name: string, item: string) {
  await user.click(screen.getByRole('button', { name: `Plus d'actions : ${name}` }));
  await user.click(await screen.findByRole('menuitem', { name: item }));
}

const names = (list: HTMLElement) =>
  within(list)
    .getAllByRole('listitem')
    .map((li) => li.querySelector('[class*="lbl"] > span:first-child')?.textContent);

describe('Règles de Plimail', () => {
  it('lists the rules in order with what they do and the account they apply to', async () => {
    const { rules } = await open();
    const list = within(rules).getByRole('list', { name: 'Règles' });
    const rows = within(list).getAllByRole('listitem');
    expect(rows).toHaveLength(3);
    expect(rows[0]?.textContent).toContain('Newsletters');
    expect(rows[0]?.textContent).toContain(
      'Expéditeur contient « newsletter » → Catégorie Newsletters, Marquer lu',
    );
    expect(rows[0]?.textContent).toContain('Tous les comptes');
    expect(rows[1]?.textContent).toContain('Perso');
    expect(rows[1]?.textContent).toContain('Déplacer Archive');
    expect(rows[1]?.textContent).toContain('Arrête les suivantes');
    expect(rows[2]?.textContent).toContain('a une pièce jointe');
    expect(rows[2]?.textContent).toContain(' ou ');
    expect(
      within(rows[0] as HTMLElement).getByRole('switch', { name: 'Activer la règle Newsletters' }),
    ).toHaveProperty('checked', true);
    expect(
      within(rows[2] as HTMLElement).getByRole('switch', { name: 'Activer la règle Alertes' }),
    ).toHaveProperty('checked', false);
  });

  it('shows the empty and the error states', async () => {
    server.use(http.get('*/api/rules', () => HttpResponse.json([])));
    await renderApp('/settings/rules');
    expect((await screen.findByText(/Aucune règle pour l'instant/)).textContent).toBeTruthy();
    server.use(http.get('*/api/rules', () => HttpResponse.json({ error: 'x' }, { status: 500 })));
    await renderApp('/settings/rules');
    const alerts = await screen.findAllByText(/Impossible de charger cette section/);
    expect(alerts.length).toBeGreaterThan(0);
  });

  it('turns a rule on and off', async () => {
    const { user, rules } = await open();
    const sw = within(rules).getByRole('switch', { name: 'Activer la règle Newsletters' });
    await user.click(sw);
    await waitFor(() => expect(rulesState()[0]?.enabled).toBe(false));
    // The whole rule went back, not only the flag.
    expect(rulesState()[0]?.actions).toHaveLength(2);
    await user.click(within(rules).getByRole('switch', { name: 'Activer la règle Alertes' }));
    await waitFor(() => expect(rulesState()[2]?.enabled).toBe(true));
  });

  it('creates a rule from the form', async () => {
    const { user, rules } = await open();
    await user.click(within(rules).getByRole('button', { name: 'Nouvelle règle' }));
    const dialog = await screen.findByRole('dialog', { name: 'Nouvelle règle' });
    await user.type(within(dialog).getByRole('textbox', { name: 'Nom' }), 'Promos');
    await user.type(within(dialog).getByRole('textbox', { name: 'Valeur de la condition 1' }), 'promo');
    await user.selectOptions(
      within(dialog).getByRole('combobox', { name: 'Comparaison de la condition 1' }),
      'commence par',
    );
    await user.click(within(dialog).getByRole('button', { name: 'Ajouter une condition' }));
    await user.selectOptions(
      within(dialog).getByRole('combobox', { name: 'Champ de la condition 2' }),
      'Pièce jointe',
    );
    await user.selectOptions(
      within(dialog).getByRole('combobox', { name: 'Quand' }),
      'Au moins une condition',
    );
    await user.selectOptions(
      within(dialog).getByRole('combobox', { name: "Type de l'action 1" }),
      'Mettre à la corbeille',
    );
    await user.click(within(dialog).getByRole('button', { name: 'Ajouter une action' }));
    await user.selectOptions(
      within(dialog).getByRole('combobox', { name: "Type de l'action 2" }),
      'Ajouter une étoile',
    );
    await user.click(within(dialog).getByRole('checkbox', { name: /Arrêter les règles suivantes/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Créer' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const created = rulesState().at(-1);
    expect(created).toMatchObject({
      name: 'Promos',
      account_id: null,
      enabled: true,
      stop_processing: true,
      condition_logic: 'OR',
      conditions: [{ field: 'from', operator: 'starts_with', value: 'promo' }, { field: 'has_attachment' }],
      actions: [{ type: 'delete' }, { type: 'star' }],
    });
    expect(await within(rules).findByText('Promos')).toBeTruthy();
  });

  it('opens the form with the conditions of « Créer une règle à partir de ce mail »', async () => {
    setRuleSeed({
      accountId: fx.accounts[0]?.id ?? '',
      conditions: [
        { field: 'from', operator: 'contains', value: 'info@raiffeisen.ch', headerName: '' },
        { field: 'subject', operator: 'contains', value: "Calendrier de l'Avent", headerName: '' },
      ],
    });
    await renderApp('/settings/rules');
    const dialog = await screen.findByRole('dialog', { name: 'Nouvelle règle' });
    const value = (n: number) =>
      (within(dialog).getByRole('textbox', { name: `Valeur de la condition ${n}` }) as HTMLInputElement)
        .value;
    expect([value(1), value(2)]).toEqual(['info@raiffeisen.ch', "Calendrier de l'Avent"]);
    expect(
      (within(dialog).getByRole('combobox', { name: 'Champ de la condition 2' }) as HTMLSelectElement).value,
    ).toBe('subject');
  });

  it('refuses a rule without a value, without sending it', async () => {
    const { user, rules } = await open();
    await user.click(within(rules).getByRole('button', { name: 'Nouvelle règle' }));
    const dialog = await screen.findByRole('dialog', { name: 'Nouvelle règle' });
    await user.click(within(dialog).getByRole('button', { name: 'Créer' }));
    expect((await within(dialog).findByRole('alert')).textContent).toBe('Une condition a une valeur vide.');
    expect(rulesState()).toHaveLength(3);
  });

  it('only offers « Déplacer » for one account, with its folders', async () => {
    const { user, rules } = await open();
    await user.click(within(rules).getByRole('button', { name: 'Nouvelle règle' }));
    const dialog = await screen.findByRole('dialog', { name: 'Nouvelle règle' });
    const type = within(dialog).getByRole('combobox', { name: "Type de l'action 1" });
    expect(within(type).queryByRole('option', { name: 'Déplacer vers un dossier' })).toBeNull();
    await user.selectOptions(within(dialog).getByRole('combobox', { name: 'Compte' }), 'Perso');
    expect(within(type).getByRole('option', { name: 'Déplacer vers un dossier' })).toBeTruthy();
    await user.selectOptions(type, 'Déplacer vers un dossier');
    await user.type(within(dialog).getByRole('textbox', { name: 'Valeur de la condition 1' }), 'x');
    await user.click(within(dialog).getByRole('button', { name: 'Créer' }));
    expect((await within(dialog).findByRole('alert')).textContent).toContain('Choisis le dossier');
    const folder = within(dialog).getByRole('combobox', { name: "Valeur de l'action 1" });
    await waitFor(() => expect(within(folder).getByRole('option', { name: 'Archive' })).toBeTruthy());
    await user.selectOptions(folder, 'Archive');
    await user.click(within(dialog).getByRole('button', { name: 'Créer' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(rulesState().at(-1)).toMatchObject({
      account_id: fx.accounts[0]?.id,
      actions: [{ type: 'move', value: 'Archive' }],
    });
  });

  it('checks the forward address', async () => {
    const { user, rules } = await open();
    await user.click(within(rules).getByRole('button', { name: 'Nouvelle règle' }));
    const dialog = await screen.findByRole('dialog', { name: 'Nouvelle règle' });
    await user.type(within(dialog).getByRole('textbox', { name: 'Valeur de la condition 1' }), 'x');
    await user.selectOptions(
      within(dialog).getByRole('combobox', { name: "Type de l'action 1" }),
      'Transférer à',
    );
    await user.type(within(dialog).getByRole('textbox', { name: "Valeur de l'action 1" }), 'pas une adresse');
    await user.click(within(dialog).getByRole('button', { name: 'Créer' }));
    expect((await within(dialog).findByRole('alert')).textContent).toContain("L'adresse de transfert");
  });

  it('asks for the password before forwarding to a new address', async () => {
    const { user, rules } = await open();
    await user.click(within(rules).getByRole('button', { name: 'Nouvelle règle' }));
    const dialog = await screen.findByRole('dialog', { name: 'Nouvelle règle' });
    await user.type(within(dialog).getByRole('textbox', { name: 'Valeur de la condition 1' }), 'x');
    await user.selectOptions(
      within(dialog).getByRole('combobox', { name: "Type de l'action 1" }),
      'Transférer à',
    );
    await user.type(
      within(dialog).getByRole('textbox', { name: "Valeur de l'action 1" }),
      'moi@ailleurs.test',
    );
    await user.click(within(dialog).getByRole('button', { name: 'Créer' }));
    const reauth = await screen.findByRole('dialog', { name: 'Confirme avec ton mot de passe' });
    expect(rulesState()).toHaveLength(3);
    await user.type(within(reauth).getByLabelText('Mot de passe'), MOCK_PASSWORD);
    await user.click(within(reauth).getByRole('button', { name: 'Confirmer' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(rulesState()).toHaveLength(4);
    expect(rulesState()[3]?.actions).toEqual([{ type: 'forward', value: 'moi@ailleurs.test' }]);
  });

  it('edits a rule', async () => {
    const { user, rules } = await open();
    await menu(user, 'Factures', 'Modifier');
    const dialog = await screen.findByRole('dialog', { name: 'Modifier la règle' });
    expect(within(dialog).getByRole('textbox', { name: 'Nom' })).toHaveProperty('value', 'Factures');
    expect(within(dialog).getByRole('combobox', { name: 'Compte' })).toHaveProperty(
      'value',
      fx.accounts[0]?.id,
    );
    expect(within(dialog).getByRole('checkbox', { name: /Arrêter les règles suivantes/ })).toHaveProperty(
      'checked',
      true,
    );
    const value = within(dialog).getByRole('textbox', { name: 'Valeur de la condition 1' });
    await user.clear(value);
    await user.type(value, 'reçu');
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(rulesState()[1]?.conditions).toEqual([{ field: 'subject', operator: 'contains', value: 'reçu' }]);
    expect(await within(rules).findByText(/Objet contient « reçu »/)).toBeTruthy();
  });

  it('shows the server message of a refused rule', async () => {
    server.use(
      http.post('*/api/rules', () =>
        HttpResponse.json(
          { error: 'A user may have at most 100 regex conditions across enabled rules' },
          { status: 400 },
        ),
      ),
    );
    const { user, rules } = await open();
    await user.click(within(rules).getByRole('button', { name: 'Nouvelle règle' }));
    const dialog = await screen.findByRole('dialog', { name: 'Nouvelle règle' });
    await user.type(within(dialog).getByRole('textbox', { name: 'Valeur de la condition 1' }), 'x');
    await user.click(within(dialog).getByRole('button', { name: 'Créer' }));
    expect((await within(dialog).findByRole('alert')).textContent).toContain('limite de 100 expressions');
  });

  it('moves a rule up and down', async () => {
    const { user, rules } = await open();
    const list = () => within(rules).getByRole('list', { name: 'Règles' });
    expect(within(rules).getByRole('button', { name: 'Monter la règle Newsletters' })).toHaveProperty(
      'disabled',
      true,
    );
    expect(within(rules).getByRole('button', { name: 'Descendre la règle Alertes' })).toHaveProperty(
      'disabled',
      true,
    );
    await user.click(within(rules).getByRole('button', { name: 'Descendre la règle Newsletters' }));
    await waitFor(() => expect(names(list())).toEqual(['Factures', 'Newsletters', 'Alertes']));
    await waitFor(() =>
      expect(
        rulesState()
          .map((r) => [r.name, r.priority])
          .sort((a, b) => Number(a[1]) - Number(b[1]))
          .map((x) => x[0]),
      ).toEqual(['Factures', 'Newsletters', 'Alertes']),
    );
    await user.click(within(rules).getByRole('button', { name: 'Monter la règle Alertes' }));
    await waitFor(() => expect(names(list())).toEqual(['Factures', 'Alertes', 'Newsletters']));
  });

  it('puts the order back when the server refuses it', async () => {
    server.use(http.patch('*/api/rules/reorder', () => HttpResponse.json({ error: 'x' }, { status: 403 })));
    const { user, rules } = await open();
    await user.click(within(rules).getByRole('button', { name: 'Descendre la règle Newsletters' }));
    expect((await within(rules).findByRole('alert')).textContent).toContain("changer l'ordre");
    await waitFor(() =>
      expect(names(within(rules).getByRole('list', { name: 'Règles' }))).toEqual([
        'Newsletters',
        'Factures',
        'Alertes',
      ]),
    );
  });

  it('asks before deleting a rule', async () => {
    const { user, rules } = await open();
    await menu(user, 'Factures', 'Supprimer');
    let confirm = await screen.findByRole('alertdialog');
    expect(confirm.textContent).toContain('Factures');
    await user.click(within(confirm).getByRole('button', { name: 'Annuler' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(rulesState()).toHaveLength(3);
    await menu(user, 'Factures', 'Supprimer');
    confirm = await screen.findByRole('alertdialog');
    await user.click(within(confirm).getByRole('button', { name: 'Supprimer' }));
    await waitFor(() => expect(within(rules).queryByText('Factures')).toBeNull());
    expect(rulesState().map((r) => r.name)).toEqual(['Newsletters', 'Alertes']);
  });

  it('runs the rules now', async () => {
    const { user, rules } = await open();
    await user.click(within(rules).getByRole('button', { name: 'Appliquer maintenant' }));
    expect(await within(rules).findByText(/C'est lancé/)).toBeTruthy();
  });

  it('says so when the server has no rules engine yet', async () => {
    server.use(
      http.post('*/api/rules/run', () =>
        HttpResponse.json(
          { error: 'Rules cannot run on this server yet', code: 'rules_unavailable' },
          { status: 503 },
        ),
      ),
    );
    const { user, rules } = await open();
    await user.click(within(rules).getByRole('button', { name: 'Appliquer maintenant' }));
    expect((await within(rules).findByRole('alert')).textContent).toContain('ne peut pas encore appliquer');
  });

  it('says so when a run is already going on', async () => {
    server.use(
      http.post('*/api/rules/run', () =>
        HttpResponse.json({ error: 'Rules are already running' }, { status: 409 }),
      ),
    );
    const { user, rules } = await open();
    await user.click(within(rules).getByRole('button', { name: 'Appliquer maintenant' }));
    expect((await within(rules).findByRole('alert')).textContent).toContain('déjà en cours');
  });

  it('keeps a rule it cannot edit, without an Edit action', async () => {
    server.use(
      http.get('*/api/rules', () =>
        HttpResponse.json([
          { ...rulesState()[0], conditions: [{ field: 'size', operator: 'gt', value: '10' }] },
        ]),
      ),
    );
    const { user } = await open();
    await user.click(screen.getByRole('button', { name: "Plus d'actions : Newsletters" }));
    expect(await screen.findByRole('menuitem', { name: 'Modifier' })).toHaveProperty('ariaDisabled', 'true');
    expect(screen.getAllByText(/ne gère pas/).length).toBeGreaterThan(0);
  });
});

describe('Adresses bloquées', () => {
  async function openBlocked() {
    const { user } = await open();
    const group = await screen.findByRole('region', { name: 'Adresses bloquées' });
    await within(group).findByText('spam@pub.example');
    return { user, group };
  }

  it('lists the blocked addresses', async () => {
    const { group } = await openBlocked();
    expect(within(group).getAllByRole('listitem')).toHaveLength(1);
  });

  it('blocks an address, lower-cased', async () => {
    const { user, group } = await openBlocked();
    await user.click(within(group).getByRole('button', { name: 'Bloquer une adresse' }));
    const dialog = await screen.findByRole('dialog', { name: 'Bloquer une adresse' });
    await user.type(within(dialog).getByRole('textbox', { name: 'Adresse' }), 'Nouveau@Pub.example');
    await user.click(within(dialog).getByRole('button', { name: 'Bloquer' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(await within(group).findByText('nouveau@pub.example')).toBeTruthy();
    expect(blockedState().map((b) => b.email_address)).toEqual(['nouveau@pub.example', 'spam@pub.example']);
  });

  it('refuses something that is not an address', async () => {
    const { user, group } = await openBlocked();
    await user.click(within(group).getByRole('button', { name: 'Bloquer une adresse' }));
    const dialog = await screen.findByRole('dialog', { name: 'Bloquer une adresse' });
    await user.type(within(dialog).getByRole('textbox', { name: 'Adresse' }), 'pas une adresse');
    await user.click(within(dialog).getByRole('button', { name: 'Bloquer' }));
    expect((await within(dialog).findByRole('alert')).textContent).toContain('adresse mail complète');
    expect(blockedState()).toHaveLength(1);
  });

  it('asks before unblocking', async () => {
    const { user, group } = await openBlocked();
    await user.click(within(group).getByRole('button', { name: 'Débloquer spam@pub.example' }));
    let confirm = await screen.findByRole('alertdialog');
    await user.click(within(confirm).getByRole('button', { name: 'Annuler' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(blockedState()).toHaveLength(1);
    await user.click(within(group).getByRole('button', { name: 'Débloquer spam@pub.example' }));
    confirm = await screen.findByRole('alertdialog');
    await user.click(within(confirm).getByRole('button', { name: 'Débloquer' }));
    await waitFor(() => expect(within(group).queryByText('spam@pub.example')).toBeNull());
    expect(blockedState()).toHaveLength(0);
  });
});

async function openServer(account?: string) {
  const user = userEvent.setup();
  await renderApp('/settings/rules');
  const group = await screen.findByRole('region', { name: 'Filtres du serveur' });
  const pick = await within(group).findByRole('combobox', { name: 'Compte des filtres du serveur' });
  if (account) await user.selectOptions(pick, account);
  return { user, group };
}

describe('Filtres du serveur (Sieve)', () => {
  it('offers only the accounts the server can filter', async () => {
    const { group } = await openServer();
    const pick = within(group).getByRole('combobox', { name: 'Compte des filtres du serveur' });
    expect(
      within(pick)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['Perso', 'selfhostr', 'Gmail', 'Proton', 'Association', 'Factures']);
  });

  it('says an account is not supported, with a readable reason', async () => {
    const { group } = await openServer('selfhostr');
    expect(await within(group).findByText('Non pris en charge')).toBeTruthy();
    expect(within(group).getByText(/pas de connexion chiffrée/)).toBeTruthy();
    expect(within(group).queryByRole('button', { name: 'Nouveau filtre' })).toBeNull();
  });

  it('says so when the server has no Sieve routes (404)', async () => {
    server.use(
      http.get('*/api/sieve/:accountId', () => HttpResponse.json({ error: 'Not found' }, { status: 404 })),
    );
    const { group } = await openServer();
    expect(await within(group).findByText('Pas encore disponible sur ce serveur.')).toBeTruthy();
  });

  it('lists every filter in order, on or off, with what it does', async () => {
    const { group } = await openServer();
    const list = await within(group).findByRole('list', { name: 'Filtres du serveur' });
    expect(names(list)).toEqual(['Promos', 'Gros fichiers']);
    const rows = within(list).getAllByRole('listitem');
    expect(rows[0]?.textContent).toContain('Expéditeur contient « promo » → Déplacer : Archive');
    expect(rows[0]?.textContent).toContain('Arrête les suivantes');
    expect(rows[1]?.textContent).toContain('Taille > 10 Mo → Drapeau');
    expect(within(list).getByRole('switch', { name: 'Activer le filtre Promos' })).toHaveProperty(
      'checked',
      true,
    );
    expect(within(list).getByRole('switch', { name: 'Activer le filtre Gros fichiers' })).toHaveProperty(
      'checked',
      false,
    );
    expect(within(group).getByRole('button', { name: 'Enregistrer les filtres' })).toHaveProperty(
      'disabled',
      true,
    );
  });

  it('creates a filter with several conditions and actions, and saves the whole list with its revision', async () => {
    const { user, group } = await openServer();
    const list = await within(group).findByRole('list', { name: 'Filtres du serveur' });
    await user.click(within(group).getByRole('button', { name: 'Nouveau filtre' }));
    const dialog = await screen.findByRole('dialog', { name: 'Nouveau filtre' });
    await user.click(within(dialog).getByRole('button', { name: 'Ajouter' }));
    expect((await within(dialog).findByRole('alert')).textContent).toContain('valeur vide');
    await user.type(within(dialog).getByRole('textbox', { name: 'Nom' }), 'Listes');
    await user.selectOptions(
      within(dialog).getByRole('combobox', { name: 'Champ de la condition 1' }),
      'En-tête',
    );
    await user.type(within(dialog).getByRole('textbox', { name: 'En-tête de la condition 1' }), 'List-Id');
    await user.selectOptions(
      within(dialog).getByRole('combobox', { name: 'Comparaison de la condition 1' }),
      'finit par',
    );
    await user.type(
      within(dialog).getByRole('textbox', { name: 'Valeur de la condition 1' }),
      '.example.org>',
    );
    await user.click(within(dialog).getByRole('button', { name: 'Ajouter une condition' }));
    await user.selectOptions(
      within(dialog).getByRole('combobox', { name: 'Champ de la condition 2' }),
      'Taille',
    );
    await user.selectOptions(
      within(dialog).getByRole('combobox', { name: 'Comparaison de la condition 2' }),
      'est inférieure à',
    );
    await user.type(within(dialog).getByRole('textbox', { name: 'Valeur de la condition 2' }), '500');
    await user.selectOptions(
      within(dialog).getByRole('combobox', { name: "Type de l'action 1" }),
      'Marquer comme lu',
    );
    await user.click(within(dialog).getByRole('button', { name: 'Ajouter une action' }));
    await user.selectOptions(
      within(dialog).getByRole('combobox', { name: "Type de l'action 2" }),
      'Transférer une copie à',
    );
    expect(within(dialog).getByText('Le message reste aussi dans cette boîte.')).toBeTruthy();
    await user.type(
      within(dialog).getByRole('textbox', { name: "Valeur de l'action 2" }),
      'moi@ailleurs.test',
    );
    await user.click(within(dialog).getByRole('checkbox', { name: /Ne pas appliquer les filtres suivants/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Ajouter' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(names(list)).toEqual(['Promos', 'Gros fichiers', 'Listes']);
    expect(within(group).getByText('Modifications non enregistrées.')).toBeTruthy();
    expect(sieveSaves).toHaveLength(0);

    await user.click(within(group).getByRole('button', { name: 'Enregistrer les filtres' }));
    // a new forward target: the password first, a wrong one is said so
    let reauth = await screen.findByRole('dialog', { name: 'Confirme avec ton mot de passe' });
    await user.type(within(reauth).getByLabelText('Mot de passe'), 'faux');
    await user.click(within(reauth).getByRole('button', { name: 'Confirmer' }));
    reauth = await screen.findByRole('dialog', { name: 'Confirme avec ton mot de passe' });
    expect(await within(reauth).findByText('Mot de passe incorrect.')).toBeTruthy();
    await user.type(within(reauth).getByLabelText('Mot de passe'), MOCK_PASSWORD);
    await user.click(within(reauth).getByRole('button', { name: 'Confirmer' }));
    expect(await within(group).findByText('Enregistré')).toBeTruthy();
    expect(sieveSaves).toHaveLength(3);
    expect(sieveSaves[0]?.body.currentPassword).toBeUndefined();
    expect(sieveSaves[2]).toMatchObject({
      route: 'saveFilters',
      body: { revision: 'r1', currentPassword: MOCK_PASSWORD },
    });
    expect(((sieveSaves[2]?.body.filters ?? []) as unknown[])[2]).toEqual({
      name: 'Listes',
      logic: 'all',
      conditions: [
        { field: 'header', headerName: 'list-id', operator: 'ends_with', value: '.example.org>' },
        { field: 'size', operator: 'under', value: '500K' },
      ],
      actions: [
        { type: 'addflag', flag: '\\Seen' },
        { type: 'redirect', address: 'moi@ailleurs.test', copy: true },
      ],
      stop: true,
    });
    // the list is now the server's: nothing left to save
    expect(within(group).getByRole('button', { name: 'Enregistrer les filtres' })).toHaveProperty(
      'disabled',
      true,
    );
  });

  it('reorders, turns off and removes filters, then saves them in the new order', async () => {
    const { user, group } = await openServer();
    const list = await within(group).findByRole('list', { name: 'Filtres du serveur' });
    await user.click(within(list).getByRole('button', { name: 'Descendre le filtre Promos' }));
    expect(names(list)).toEqual(['Gros fichiers', 'Promos']);
    await user.click(within(list).getByRole('switch', { name: 'Activer le filtre Gros fichiers' }));
    await user.click(within(list).getByRole('switch', { name: 'Activer le filtre Promos' }));
    await menu(user, 'Promos', 'Supprimer');
    const confirm = await screen.findByRole('alertdialog');
    await user.click(within(confirm).getByRole('button', { name: 'Annuler' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    await menu(user, 'Promos', 'Supprimer');
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Retirer' }));
    await waitFor(() => expect(names(list)).toEqual(['Gros fichiers']));
    await user.click(within(group).getByRole('button', { name: 'Enregistrer les filtres' }));
    await waitFor(() => expect(sieveSaves).toHaveLength(1));
    const saved = sieveSaves[0]?.body.filters as Array<Record<string, unknown>>;
    expect(saved.map((f) => [f.name, f.enabled])).toEqual([['Gros fichiers', undefined]]);
  });

  it('puts the list back as it was with « Annuler les changements »', async () => {
    const { user, group } = await openServer();
    const list = await within(group).findByRole('list', { name: 'Filtres du serveur' });
    await user.click(within(list).getByRole('button', { name: 'Monter le filtre Gros fichiers' }));
    await user.click(within(group).getByRole('button', { name: 'Annuler les changements' }));
    expect(names(list)).toEqual(['Promos', 'Gros fichiers']);
    expect(within(group).queryByText('Modifications non enregistrées.')).toBeNull();
  });

  it('edits a filter, warns about a redirect that keeps no copy, and refuses one back to this mailbox', async () => {
    const { user, group } = await openServer();
    await within(group).findByRole('list', { name: 'Filtres du serveur' });
    await menu(user, 'Promos', 'Modifier');
    const dialog = await screen.findByRole('dialog', { name: 'Modifier le filtre' });
    expect(within(dialog).getByRole('textbox', { name: 'Valeur de la condition 1' })).toHaveProperty(
      'value',
      'promo',
    );
    await user.selectOptions(
      within(dialog).getByRole('combobox', { name: "Type de l'action 1" }),
      'Rediriger vers (sans garder de copie)',
    );
    expect(within(dialog).getByText(/ne reste pas dans cette boîte/)).toBeTruthy();
    const own = fx.accounts[0]?.email_address ?? '';
    await user.type(within(dialog).getByRole('textbox', { name: "Valeur de l'action 1" }), own);
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    expect((await within(dialog).findByRole('alert')).textContent).toContain('cette même boîte');
    await user.clear(within(dialog).getByRole('textbox', { name: "Valeur de l'action 1" }));
    await user.type(
      within(dialog).getByRole('textbox', { name: "Valeur de l'action 1" }),
      'moi@ailleurs.test',
    );
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    expect(await within(group).findByText(/Rediriger : moi@ailleurs.test/)).toBeTruthy();
  });

  it('warns that a discard cannot be undone', async () => {
    const { user, group } = await openServer();
    await within(group).findByRole('list', { name: 'Filtres du serveur' });
    await user.click(within(group).getByRole('button', { name: 'Nouveau filtre' }));
    const dialog = await screen.findByRole('dialog', { name: 'Nouveau filtre' });
    await user.selectOptions(
      within(dialog).getByRole('combobox', { name: "Type de l'action 1" }),
      'Supprimer définitivement',
    );
    expect(within(dialog).getByText(/ne pourra pas être récupéré/)).toBeTruthy();
  });

  it('says the filters changed elsewhere when the save is stale', async () => {
    const { user, group } = await openServer();
    const list = await within(group).findByRole('list', { name: 'Filtres du serveur' });
    const a = sieveState()[fx.id(101)];
    if (a?.kind === 'ok') a.revision = 7;
    await user.click(within(list).getByRole('button', { name: 'Monter le filtre Gros fichiers' }));
    expect(names(list)).toEqual(['Gros fichiers', 'Promos']);
    await user.click(within(group).getByRole('button', { name: 'Enregistrer les filtres' }));
    expect((await within(group).findByRole('alert')).textContent).toContain('modifiés ailleurs');
    expect(screen.queryByRole('alertdialog')).toBeNull();
    // the server's list replaces the one edited here, and the next save carries its revision
    await waitFor(() => expect(names(list)).toEqual(['Promos', 'Gros fichiers']));
    await user.click(within(list).getByRole('button', { name: 'Monter le filtre Gros fichiers' }));
    await user.click(within(group).getByRole('button', { name: 'Enregistrer les filtres' }));
    expect(await within(group).findByText('Enregistré')).toBeTruthy();
    expect(sieveSaves.at(-1)?.body.revision).toBe('r7');
  });

  it('shows the filters read only while the server has script writes off', async () => {
    const { group } = await openServer('Factures');
    expect(await within(group).findByText(/en lecture seule sur cette instance/)).toBeTruthy();
    expect(within(group).queryByRole('button', { name: 'Nouveau filtre' })).toBeNull();
    expect(within(group).queryByRole('button', { name: 'Enregistrer les filtres' })).toBeNull();
  });

  it("asks before adding Plimail's include to the user's own active script", async () => {
    const { user, group } = await openServer('Gmail');
    await within(group).findByText(/une ligne « include »/);
    await user.click(within(group).getByRole('button', { name: 'Nouveau filtre' }));
    const dialog = await screen.findByRole('dialog', { name: 'Nouveau filtre' });
    await user.type(within(dialog).getByRole('textbox', { name: 'Valeur de la condition 1' }), 'x');
    await user.selectOptions(
      within(dialog).getByRole('combobox', { name: "Type de l'action 1" }),
      'Marquer comme lu',
    );
    await user.click(within(dialog).getByRole('button', { name: 'Ajouter' }));
    await user.click(within(group).getByRole('button', { name: 'Enregistrer les filtres' }));
    const confirm = await screen.findByRole('alertdialog');
    expect(confirm.textContent).toContain('mon-script');
    expect(sieveSaves).toHaveLength(0);
    await user.click(within(confirm).getByRole('button', { name: 'Annuler' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(sieveSaves).toHaveLength(0);
    await user.click(within(group).getByRole('button', { name: 'Enregistrer les filtres' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Ajouter' }));
    expect(await within(group).findByText('Enregistré')).toBeTruthy();
    expect(sieveSaves[0]?.body.replaceActive).toBeUndefined();
  });

  it('asks before replacing a script that cannot include Plimail', async () => {
    const { user, group } = await openServer('Proton');
    await within(group).findByRole('button', { name: 'Nouveau filtre' });
    expect(within(group).queryByText(/une ligne « include »/)).toBeNull();
    await user.click(within(group).getByRole('button', { name: 'Nouveau filtre' }));
    const dialog = await screen.findByRole('dialog', { name: 'Nouveau filtre' });
    await user.type(within(dialog).getByRole('textbox', { name: 'Valeur de la condition 1' }), 'x');
    await user.selectOptions(
      within(dialog).getByRole('combobox', { name: "Type de l'action 1" }),
      'Marquer comme lu',
    );
    await user.click(within(dialog).getByRole('button', { name: 'Ajouter' }));
    await user.click(within(group).getByRole('button', { name: 'Enregistrer les filtres' }));
    const confirm = await screen.findByRole('alertdialog', { name: 'Remplacer le script actif ?' });
    expect(confirm.textContent).toContain('mon-script');
    expect(sieveSaves).toHaveLength(1);
    await user.click(within(confirm).getByRole('button', { name: 'Remplacer' }));
    expect(await within(group).findByText('Enregistré')).toBeTruthy();
    expect(sieveSaves[1]?.body).toMatchObject({ replaceActive: true });
  });

  it('can store the filters without activating them', async () => {
    const { user, group } = await openServer('Proton');
    await within(group).findByRole('button', { name: 'Nouveau filtre' });
    await user.click(within(group).getByRole('button', { name: 'Nouveau filtre' }));
    const dialog = await screen.findByRole('dialog', { name: 'Nouveau filtre' });
    await user.type(within(dialog).getByRole('textbox', { name: 'Valeur de la condition 1' }), 'x');
    await user.selectOptions(
      within(dialog).getByRole('combobox', { name: "Type de l'action 1" }),
      'Marquer comme lu',
    );
    await user.click(within(dialog).getByRole('button', { name: 'Ajouter' }));
    await user.click(within(group).getByRole('button', { name: 'Enregistrer les filtres' }));
    const confirm = await screen.findByRole('alertdialog');
    await user.click(within(confirm).getByRole('button', { name: 'Enregistrer sans activer' }));
    expect(await within(group).findByText('Enregistré')).toBeTruthy();
    expect(sieveSaves[1]?.body).toMatchObject({ activate: false });
    expect(sieveState()[fx.id(104)]).toMatchObject({ otherActive: 'mon-script' });
  });

  it('shows a script Plimail did not write as read-only text, and edits it as raw text', async () => {
    const { user, group } = await openServer('Association');
    const script = await within(group).findByRole('textbox', { name: 'Script actuel' });
    expect(within(group).queryByRole('button', { name: 'Enregistrer les filtres' })).toBeNull();
    expect(script).toHaveProperty('readOnly', true);
    expect((script as HTMLTextAreaElement).value).toContain('fileinto "X"');
    expect(within(group).queryByRole('button', { name: 'Nouveau filtre' })).toBeNull();
    await user.click(within(group).getByRole('button', { name: 'Modifier le script' }));
    const editor = within(group).getByRole('textbox', { name: 'Éditeur de script Sieve' });
    expect(editor).toHaveProperty('value', (script as HTMLTextAreaElement).value);
    await user.clear(editor);
    await user.type(editor, 'une erreur');
    await user.click(within(group).getByRole('button', { name: 'Vérifier' }));
    expect((await within(group).findByRole('alert')).textContent).toContain('syntax error');
    await user.clear(editor);
    await user.type(editor, 'keep;');
    await user.click(within(group).getByRole('button', { name: 'Vérifier' }));
    expect(await within(group).findByText('Le serveur accepte ce script.')).toBeTruthy();
    await user.click(within(group).getByRole('button', { name: 'Enregistrer le script' }));
    expect(await within(group).findByText('Enregistré')).toBeTruthy();
    expect(sieveSaves[0]).toMatchObject({ route: 'saveScript', body: { content: 'keep;', activate: true } });
  });

  it('says script writes are off (503) and that the server refused the login (502)', async () => {
    server.use(
      http.put('*/api/sieve/:accountId/filters', () =>
        HttpResponse.json({ error: 'x', code: 'sieve_read_only' }, { status: 503 }),
      ),
    );
    const { user, group } = await openServer();
    await within(group).findByRole('list', { name: 'Filtres du serveur' });
    await menu(user, 'Promos', 'Supprimer');
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Retirer' }));
    await user.click(within(group).getByRole('button', { name: 'Enregistrer les filtres' }));
    expect((await within(group).findByRole('alert')).textContent).toContain('lecture seule');

    server.use(
      http.put('*/api/sieve/:accountId/filters', () =>
        HttpResponse.json({ error: 'x', code: 'sieve_auth_failed' }, { status: 502 }),
      ),
    );
    await user.click(within(group).getByRole('button', { name: 'Enregistrer les filtres' }));
    await waitFor(() =>
      expect(within(group).getByRole('alert').textContent).toContain('refusé la connexion'),
    );
  });
});

describe("Réponse d'absence", () => {
  it('points to the Répondeur section, which now edits it', async () => {
    await renderApp('/settings/rules');
    const group = await screen.findByRole('region', { name: "Réponse d'absence" });
    expect(within(group).queryByRole('switch')).toBeNull();
    expect(within(group).getByRole('link', { name: 'Ouvrir le répondeur' }).getAttribute('href')).toBe(
      '/settings/mail#autoreply',
    );
  });
});
