// The backup page, on the mock server (msw): no real instance is read, written or restored.
import { route, SessionExpiredError } from '@plimail/client';
import { act, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { leave, resetRestoring } from '../app/restoring.ts';
import { adminHandlers, adminMock, mockPlan, resetAdminMocks } from '../mocks/admin.ts';
import { server } from '../mocks/server.ts';
import { offlineStore } from '../offline/store.ts';
import { reportCallError } from '../screens/auth/session.ts';
import { renderApp } from '../test/renderApp.tsx';

beforeEach(() => {
  resetRestoring();
  resetAdminMocks();
  server.use(...adminHandlers);
});

const SECRET = 'correct-horse';
const inFiveMinutes = () => new Date(Date.now() + 5 * 60_000).toISOString();

async function open() {
  const user = userEvent.setup();
  await renderApp('/settings/admin/backup');
  await screen.findByRole('heading', { level: 1, name: 'Sauvegarde' });
  await screen.findByRole('region', { name: 'Télécharger' });
  return user;
}

/** The first of the two actions asks who is there, in a dialog. */
async function askWho(user: ReturnType<typeof userEvent.setup>, action = 'Télécharger') {
  await user.click(screen.getByRole('button', { name: action }));
  return within(await screen.findByRole('dialog', { name: 'Confirmer votre identité' }));
}

const archive = () =>
  new File([new Uint8Array([31, 139, 8, 0])], 'plimail-backup.tar.gz', { type: 'application/gzip' });

describe('admin: backup, confirmation', () => {
  it('locks the download and the restore until the admin confirms their password', async () => {
    const user = await open();
    expect(screen.queryByLabelText('Phrase secrète')).toBeNull();
    expect(screen.queryByLabelText('Fichier de sauvegarde')).toBeNull();
    const who = await askWho(user, 'Choisir un fichier');
    await user.type(who.getByLabelText('Mot de passe'), 'nope');
    await user.click(who.getByRole('button', { name: 'Confirmer' }));
    expect(await who.findByText('Mot de passe incorrect.')).toBeTruthy();
    await user.clear(who.getByLabelText('Mot de passe'));
    await user.type(who.getByLabelText('Mot de passe'), SECRET);
    await user.click(who.getByRole('button', { name: 'Confirmer' }));
    // Both forms open at once.
    expect(await screen.findByRole('button', { name: 'Préparer la sauvegarde' })).toBeTruthy();
    expect(screen.getByLabelText('Fichier de sauvegarde')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('asks for the two-factor code when the admin has one', async () => {
    adminMock.reauth = 'totp';
    adminMock.reauthSecret = '123456';
    const user = await open();
    const who = await askWho(user);
    await user.type(who.getByLabelText('Code de double authentification'), '123456');
    await user.click(who.getByRole('button', { name: 'Confirmer' }));
    expect(await screen.findByRole('button', { name: 'Préparer la sauvegarde' })).toBeTruthy();
  });

  it('says the hour before asking when the password was changed less than an hour ago', async () => {
    adminMock.newUntil = new Date(Date.now() + 30 * 60_000).toISOString();
    await open();
    expect(await screen.findByText(/Votre mot de passe a été changé il y a moins d’une heure/)).toBeTruthy();
    expect(screen.getByText(/Possible à partir de \d{2}[:h ]\d{2}/)).toBeTruthy();
    expect(screen.queryByLabelText('Mot de passe')).toBeNull();
  });

  it('explains why an admin without a password cannot back up', async () => {
    adminMock.reauth = 'oidc';
    await open();
    expect(screen.getByText(/n'a pas de mot de passe/)).toBeTruthy();
    for (const name of ['Télécharger', 'Choisir un fichier'])
      expect(screen.getByRole('button', { name })).toHaveProperty('disabled', true);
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
    expect(adminMock.prepareBodies[0]).toEqual({
      includeSecrets: true,
      includeChatFiles: true,
      passphrase: 'a long passphrase',
    });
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

describe('admin: backup, the team conversations', () => {
  it('says before the backup that private messages are in it, and can leave the files out', async () => {
    adminMock.reauthSecret = SECRET;
    const user = await open();
    expect(
      screen.getByText(/Les messages privés n’y sont que si vous incluez les mots de passe et les clés/),
    ).toBeTruthy();
    const who = await askWho(user);
    await user.type(who.getByLabelText('Mot de passe'), SECRET);
    await user.click(who.getByRole('button', { name: 'Confirmer' }));
    expect(await screen.findByText(/qui a le fichier et la phrase secrète peut tout lire/)).toBeTruthy();
    await user.click(screen.getByRole('switch', { name: 'Inclure les fichiers de la Messagerie' }));
    expect(screen.getByText(/chaque message dira quels fichiers manquent/)).toBeTruthy();
    await user.type(screen.getByLabelText('Phrase secrète'), 'a long passphrase');
    await user.type(screen.getByLabelText('Confirmer la phrase secrète'), 'a long passphrase');
    await user.click(screen.getByRole('button', { name: 'Préparer la sauvegarde' }));
    await screen.findByRole('link', { name: 'Télécharger la sauvegarde' });
    expect(adminMock.prepareBodies[0]).toMatchObject({ includeChatFiles: false });
  });

  it('shows the size of the files against the limit before the backup is made', async () => {
    adminMock.confirmedUntil = inFiveMinutes();
    adminMock.backupCheck = { chatFiles: { count: 3, bytes: 30_000_000 }, maxBytes: 52_428_800 };
    await open();
    expect(
      await screen.findByText(/Ces fichiers font .*30.*, et ce serveur restaure .*52.* au plus\./),
    ).toBeTruthy();
  });

  it('says it when they are over the limit, and offers to go without them, before and after', async () => {
    adminMock.confirmedUntil = inFiveMinutes();
    adminMock.backupCheck = { chatFiles: { count: 3, bytes: 90_000_000 }, maxBytes: 52_428_800 };
    adminMock.prepareWarnings = [
      {
        code: 'over_restore_limit',
        message: 'over',
        over: { what: 'file', size: 91_000_000, max: 52_428_800, setting: 91_226_112 },
      },
    ];
    const user = await open();
    expect(
      await screen.findByText(/ne pourrait pas restaurer cette sauvegarde. Faites-la sans eux/),
    ).toBeTruthy();
    await user.type(screen.getByLabelText('Phrase secrète'), 'a long passphrase');
    await user.type(screen.getByLabelText('Confirmer la phrase secrète'), 'a long passphrase');
    await user.click(screen.getByRole('button', { name: 'Préparer la sauvegarde' }));
    expect(await screen.findByText(/aussi la refaire sans les fichiers de la Messagerie/)).toBeTruthy();
    expect(screen.getByText(/pendant 10 minutes/)).toBeTruthy();
    await user.click(screen.getByRole('switch', { name: 'Inclure les fichiers de la Messagerie' }));
    expect(screen.queryByText(/Faites-la sans eux/)).toBeNull();
  });

  it('says that the private messages are only in the full backup, at the choice', async () => {
    adminMock.confirmedUntil = inFiveMinutes();
    adminMock.backupCheck = {
      chatFiles: { count: 3, bytes: 90_000_000 },
      channelFiles: { count: 1, bytes: 30_000_000 },
      maxBytes: 52_428_800,
    };
    const user = await open();
    expect(await screen.findByText(/ne pourrait pas restaurer cette sauvegarde/)).toBeTruthy();
    expect(screen.getByText(/messages privés compris : qui a le fichier/)).toBeTruthy();
    await user.click(screen.getByRole('switch', { name: 'Inclure mots de passe et clés' }));
    expect(
      screen.getByText(/messages privés de la Messagerie ne seront pas dans cette sauvegarde/),
    ).toBeTruthy();
    expect(screen.queryByText(/messages privés compris : qui a le fichier/)).toBeNull();
    // The files of the private messages do not count any more.
    expect(screen.getByText(/Ces fichiers font .*30/)).toBeTruthy();
  });

  it.each([
    ['chat_private_kept', /ceux de ce serveur restent en place/],
    ['chat_private_absent', /seule une sauvegarde complète les contient/],
    ['chat_private_lost', /Les messages privés de ce serveur seront supprimés définitivement/],
    ['chat_private_some_lost', /Une partie des messages privés de ce serveur sera supprimée/],
  ])(
    'says in the plan and in the confirmation what becomes of the private messages: %s',
    async (code, words) => {
      adminMock.confirmedUntil = inFiveMinutes();
      const { warnings, ...plan } = mockPlan();
      server.use(
        http.post('*/api/admin/backup/restore', () =>
          HttpResponse.json({
            ...plan,
            warnings: [...warnings.filter((w) => w.code !== 'chat_deleted'), { code, message: 'x' }],
          }),
        ),
      );
      const user = await open();
      await user.upload(screen.getByLabelText('Fichier de sauvegarde'), archive());
      await user.type(screen.getByLabelText('Phrase secrète de la sauvegarde'), 'a long passphrase');
      await user.click(screen.getByRole('button', { name: 'Analyser' }));
      expect((await screen.findByText(words)).closest('ul')).toBeNull();
      // An alert when something is lost, a plain line otherwise.
      expect(Boolean(screen.getByText(words).closest('[role="alert"]'))).toBe(code.endsWith('lost'));
      await user.click(screen.getByRole('button', { name: 'Restaurer…' }));
      const d = await screen.findByRole('alertdialog', { name: "Remplacer toute l'instance ?" });
      expect(within(d).getByText(words)).toBeTruthy();
    },
  );

  it.each(['accounts_renamed', 'accounts_renamed_apart'])(
    'says in red, and again before the restore, that an account becomes another: %s',
    async (code) => {
      adminMock.confirmedUntil = inFiveMinutes();
      const { warnings, ...plan } = mockPlan();
      server.use(
        http.post('*/api/admin/backup/restore', () =>
          HttpResponse.json({
            ...plan,
            warnings: [...warnings, { code, message: 'x', items: ['alice → mallory'] }],
          }),
        ),
      );
      const user = await open();
      await user.upload(screen.getByLabelText('Fichier de sauvegarde'), archive());
      await user.type(screen.getByLabelText('Phrase secrète de la sauvegarde'), 'a long passphrase');
      await user.click(screen.getByRole('button', { name: 'Analyser' }));
      const words = /Des comptes changent de nom.* : alice → mallory\./;
      expect((await screen.findByText(words)).closest('[role="alert"]')).toBeTruthy();
      await user.click(screen.getByRole('button', { name: 'Restaurer…' }));
      const d = await screen.findByRole('alertdialog', { name: "Remplacer toute l'instance ?" });
      expect(within(d).getByText(words)).toBeTruthy();
    },
  );

  it('says apart, and again before the restore, that the files of this server will be lost', async () => {
    adminMock.confirmedUntil = inFiveMinutes();
    const { warnings, ...plan } = mockPlan();
    server.use(
      http.post('*/api/admin/backup/restore', () =>
        HttpResponse.json({
          ...plan,
          warnings: [
            ...warnings.filter((w) => w.code !== 'chat_deleted'),
            { code: 'chat_goes_back', message: 'back' },
            { code: 'chat_files_lost', message: 'lost' },
          ],
        }),
      ),
    );
    const user = await open();
    await user.upload(screen.getByLabelText('Fichier de sauvegarde'), archive());
    await user.type(screen.getByLabelText('Phrase secrète de la sauvegarde'), 'a long passphrase');
    await user.click(screen.getByRole('button', { name: 'Analyser' }));
    const lost = /Tous les fichiers de la Messagerie qui sont sur ce serveur seront supprimés définitivement/;
    expect((await screen.findByText(lost)).closest('ul')).toBeNull();
    expect(screen.getByText(/La Messagerie revient au jour de la sauvegarde/).closest('ul')).toBeNull();
    expect(screen.getByText(/peut prendre plusieurs minutes/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Restaurer…' }));
    const d = await screen.findByRole('alertdialog', { name: "Remplacer toute l'instance ?" });
    expect(within(d).getByText(lost)).toBeTruthy();
  });

  it('says what to do when the files are too large for any server', async () => {
    adminMock.confirmedUntil = inFiveMinutes();
    server.use(
      http.post('*/api/admin/backup/prepare', () =>
        HttpResponse.json({ error: 'too large', code: 'chat_files_too_large' }, { status: 400 }),
      ),
    );
    const user = await open();
    await user.type(screen.getByLabelText('Phrase secrète'), 'a long passphrase');
    await user.type(screen.getByLabelText('Confirmer la phrase secrète'), 'a long passphrase');
    await user.click(screen.getByRole('button', { name: 'Préparer la sauvegarde' }));
    expect(await screen.findByText(/Faites-la sans ces fichiers/)).toBeTruthy();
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

  it('says why a restore that nobody would come back from is refused, and what to do', async () => {
    adminMock.confirmedUntil = inFiveMinutes();
    server.use(
      http.post('*/api/admin/backup/restore', () =>
        HttpResponse.json({ error: 'x', code: 'nobody_back', items: ['rox', 'zoe'] }, { status: 400 }),
      ),
    );
    const user = await open();
    await user.upload(screen.getByLabelText('Fichier de sauvegarde'), archive());
    await user.click(screen.getByRole('button', { name: 'Analyser' }));
    expect(await screen.findByText(/plus personne ne pourrait administrer.*\(rox, zoe\)/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Restaurer…' })).toBeNull();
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
    // Alone above the lists, and not one more line among the warnings.
    expect(
      screen
        .getByText(/toutes les conversations de ce serveur seront supprimées définitivement/)
        .closest('ul'),
    ).toBeNull();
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
    expect(
      within(d).getByText(/toutes les conversations de ce serveur seront supprimées définitivement/),
    ).toBeTruthy();
    const go = within(d).getByRole('button', { name: 'Remplacer et restaurer' });
    expect(go.hasAttribute('disabled') || go.getAttribute('aria-disabled') === 'true').toBe(true);
    await user.type(within(d).getByLabelText('Tapez « RESTAURER » pour confirmer'), 'restaurer');
    await user.click(go);
    expect(adminMock.restoreCalls).toHaveLength(1); // still only the dry run
    await user.clear(within(d).getByLabelText('Tapez « RESTAURER » pour confirmer'));
    await user.type(within(d).getByLabelText('Tapez « RESTAURER » pour confirmer'), 'RESTAURER');
    await user.click(within(d).getByRole('button', { name: 'Remplacer et restaurer' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Restauration terminée' })).toBeTruthy();
    expect(screen.getByText('Restauration terminée : 20 enregistrements.')).toBeTruthy();
    await waitFor(() => expect(adminMock.restoreCalls).toHaveLength(2));
    expect(adminMock.restoreCalls[1]?.query).toEqual({
      mode: 'replace',
      planHash: 'a'.repeat(64),
      confirm: 'wipe',
    });
    expect(screen.getByRole('button', { name: 'Continuer' })).toBeTruthy();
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

describe('admin: a restore holds the tabs of the browser', () => {
  let left: string[] = [];
  /** Another tab: what it hears, and what it says. */
  let other: BroadcastChannel;
  let heard: string[] = [];
  beforeEach(() => {
    left = [];
    heard = [];
    vi.spyOn(leave, 'to').mockImplementation((url) => void left.push(url));
    other = new BroadcastChannel('plimail-restore');
    other.onmessage = (ev) => heard.push(ev.data);
    adminMock.confirmedUntil = inFiveMinutes();
  });
  afterEach(() => {
    other.close();
    vi.restoreAllMocks();
  });

  /** Up to the restore, which answers when `answer` is called. */
  async function restoring() {
    let answer: (res: Response) => void = () => {};
    const user = await open();
    await user.upload(screen.getByLabelText('Fichier de sauvegarde'), archive());
    await user.type(screen.getByLabelText('Phrase secrète de la sauvegarde'), 'a long passphrase');
    await user.click(screen.getByRole('button', { name: 'Analyser' }));
    await screen.findByText('Ce que la restauration fera');
    const reply = new Promise<Response>((resolve) => {
      answer = resolve;
    });
    server.use(http.post('*/api/admin/backup/restore', () => reply));
    await user.click(screen.getByRole('button', { name: 'Restaurer…' }));
    const d = await screen.findByRole('alertdialog');
    await user.type(within(d).getByLabelText('Tapez « RESTAURER » pour confirmer'), 'RESTAURER');
    await user.click(within(d).getByRole('button', { name: 'Remplacer et restaurer' }));
    await screen.findByRole('heading', { level: 1, name: 'Restauration en cours' });
    return { user, answer };
  }
  const restored = (signedOut: boolean) =>
    new HttpResponse(
      `${JSON.stringify({ ok: true, mode: 'replace', backupId: '0b6f0f6e-6d9b-4c3f-9a53-5b1f2f6a0c11', rows: 20, counts: {}, alreadyRestored: false, signedOut })}\n`,
      { headers: { 'Content-Type': 'application/x-ndjson' } },
    ) as unknown as Response;
  const refusedCall = () =>
    reportCallError(route('mail.unreadCounts'), new SessionExpiredError('mail.unreadCounts', 401, {}));

  it('keeps the result until « Continuer », whatever the calls of the old session answer', async () => {
    await offlineStore().put('queries', 'k', { old: 'mail' });
    const { user, answer } = await restoring();
    expect(screen.queryByRole('navigation')).toBeNull();
    await waitFor(() => expect(heard).toContain('running'));
    let asked = 0;
    server.use(
      http.all('*/api/*', () => {
        asked++;
        return HttpResponse.json({ error: 'Not authenticated' }, { status: 401 });
      }),
    );
    act(refusedCall);
    answer(restored(false));
    await screen.findByRole('heading', { level: 1, name: 'Restauration terminée' });
    act(refusedCall);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(screen.getByText('Restauration terminée : 20 enregistrements.')).toBeTruthy();
    expect(asked).toBe(0);
    expect(left).toEqual([]);
    await waitFor(() => expect(heard).toContain('restored'));
    expect(await offlineStore().getAll('queries')).toEqual([]);
    await user.click(screen.getByRole('button', { name: 'Continuer' }));
    expect(left).toEqual(['/']);
  });

  it('says to sign in again, and why, to an administrator the backup does not have', async () => {
    const { user, answer } = await restoring();
    answer(restored(true));
    expect(await screen.findByText(/la sauvegarde ne contient pas d'administrateur/)).toBeTruthy();
    await waitFor(() => expect(heard).toContain('signedOut'));
    await user.click(screen.getByRole('button', { name: 'Se reconnecter' }));
    expect(left).toEqual(['/login?notice=restored']);
  });

  it('comes back to the page as it was, with the reason, when the server refused', async () => {
    const { answer } = await restoring();
    answer(
      HttpResponse.json({ error: 'changed', code: 'plan_changed' }, { status: 409 }) as unknown as Response,
    );
    expect(await screen.findByText(/a changé depuis l'analyse/)).toBeTruthy();
    expect((screen.getByLabelText('Phrase secrète de la sauvegarde') as HTMLInputElement).value).toBe(
      'a long passphrase',
    );
    expect(screen.getByRole('button', { name: 'Analyser' }).hasAttribute('disabled')).toBe(false);
    await waitFor(() => expect(heard).toContain('refused'));
    expect(left).toEqual([]);
  });

  it('claims nothing when no answer of the server came back', async () => {
    const { user, answer } = await restoring();
    answer(new HttpResponse('<html>502</html>', { status: 502 }) as unknown as Response);
    await screen.findByRole('heading', { level: 1, name: 'Réponse perdue' });
    await user.click(screen.getByRole('button', { name: 'Continuer' }));
    expect(left).toEqual(['/']);
  });

  it('another tab shows nothing of before during the restore, then loads everything again', async () => {
    await renderApp('/mail');
    act(() => other.postMessage('running'));
    await screen.findByText(/dans un autre onglet/);
    expect(screen.queryByRole('navigation')).toBeNull();
    // Refused: the app comes back.
    other.postMessage('refused');
    await waitFor(() => expect(screen.queryByText(/dans un autre onglet/)).toBeNull());
    expect(left).toEqual([]);
    other.postMessage('running');
    await screen.findByText(/dans un autre onglet/);
    other.postMessage('restored');
    await waitFor(() => expect(left).toEqual(['/']));
    other.postMessage('signedOut');
    await waitFor(() => expect(left).toEqual(['/', '/login?notice=restored']));
  });
});
