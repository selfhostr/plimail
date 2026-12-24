import { screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as fx from '../../mocks/fixtures.ts';
import { server } from '../../mocks/server.ts';
import { dataHandlers, dataMock, resetDataMocks } from '../../mocks/settings/data.ts';
import { findNestedDialog } from '../../test/dialogs.ts';
import { renderApp } from '../../test/renderApp.tsx';

beforeEach(() => {
  server.use(...dataHandlers);
  resetDataMocks();
  localStorage.clear();
  URL.createObjectURL = vi.fn(() => 'blob:x');
  URL.revokeObjectURL = vi.fn();
  HTMLAnchorElement.prototype.click = vi.fn();
});

function mbox(ids: (string | null)[]): File {
  const text = ids
    .map(
      (id, i) =>
        `From a@x.test Mon Dec  1 10:00:00 2026\n${id ? `Message-ID: <${id}>\n` : ''}Subject: Mail ${i + 1}\n\ncorps ${i + 1}\n\n`,
    )
    .join('');
  return new File([text], 'boite.mbox', { type: 'application/mbox' });
}

const perso = fx.accounts[0]?.id ?? '';

/** « Exporter » or « Importer » opens a menu, whose item opens the dialog of that export or import. */
async function openItem(
  user: ReturnType<typeof userEvent.setup>,
  menu: 'Exporter' | 'Importer',
  item: string,
) {
  await user.click(await screen.findByRole('button', { name: menu }));
  await user.click(await screen.findByRole('menuitem', { name: item }));
}

describe('settings data: export', () => {
  it('downloads the folder as mbox, with the account and folder asked', async () => {
    const user = userEvent.setup();
    await renderApp('/settings/data');
    await openItem(user, 'Exporter', 'Mails (.mbox)');
    const folder = await screen.findByRole('combobox', { name: 'Dossier à exporter' });
    await waitFor(() => expect(within(folder).getAllByRole('option').length).toBeGreaterThan(1));
    await user.click(screen.getByRole('button', { name: 'Télécharger : Mails (.mbox)' }));
    expect(await screen.findByText('Fichier téléchargé')).toBeTruthy();
    const q = new URLSearchParams(dataMock.downloads[0]);
    expect(q.get('accountId')).toBe(perso);
    expect(q.get('folder')).toBeTruthy();
  });

  it('says so when the server cannot export yet', async () => {
    dataMock.unavailable.add('mbox');
    const user = userEvent.setup();
    await renderApp('/settings/data');
    await openItem(user, 'Exporter', 'Mails (.mbox)');
    const folder = await screen.findByRole('combobox', { name: 'Dossier à exporter' });
    await waitFor(() => expect(within(folder).getAllByRole('option').length).toBeGreaterThan(1));
    await user.click(screen.getByRole('button', { name: 'Télécharger : Mails (.mbox)' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/Pas encore disponible/);
  });

  it('exports the calendar and the contacts', async () => {
    const user = userEvent.setup();
    await renderApp('/settings/data');
    for (const label of ['Agenda (.ics)', 'Contacts (.vcf)']) {
      await openItem(user, 'Exporter', label);
      const button = await screen.findByRole('button', { name: `Télécharger : ${label}` });
      await waitFor(() => expect(button.hasAttribute('disabled')).toBe(false));
      await user.click(button);
      await user.click(await screen.findByRole('button', { name: 'Fermer' }));
    }
    await waitFor(() => expect(dataMock.downloads.map((x) => x.split(':')[0])).toEqual(['ics', 'vcf']));
  });

  it('exports the settings as JSON without a server route', async () => {
    const user = userEvent.setup();
    await renderApp('/settings/data');
    await openItem(user, 'Exporter', 'Réglages (.json)');
    const button = await screen.findByRole('button', { name: 'Télécharger : Réglages (.json)' });
    await waitFor(() => expect(button.hasAttribute('disabled')).toBe(false));
    await user.click(button);
    expect(await screen.findByText('Fichier téléchargé')).toBeTruthy();
    const blob = (URL.createObjectURL as ReturnType<typeof vi.fn>).mock.calls[0]?.[0] as Blob;
    const json = JSON.parse(await blob.text());
    expect(Object.keys(json)).toEqual(['version', 'exportedAt', 'preferences', 'signatures', 'rules']);
  });

  it('prepares the full archive with a real progress, then offers the download', async () => {
    const user = userEvent.setup();
    await renderApp('/settings/data');
    await openItem(user, 'Exporter', 'Tout exporter');
    await user.click(await screen.findByRole('button', { name: "Préparer l'archive" }));
    expect(await screen.findByRole('progressbar', { name: "Progression de l'archive" })).toBeTruthy();
    expect(await screen.findByText(/Archive prête \(5.0 Mo\)/, undefined, { timeout: 6000 })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: "Télécharger l'archive" }));
    await waitFor(() => expect(URL.createObjectURL).toHaveBeenCalled());
    expect(localStorage.getItem('plimail.exportJob')).toBe('job-1');
  }, 15_000);

  it('asks for the data Plimail holds, not for mail, and says the mail stays at the provider', async () => {
    const user = userEvent.setup();
    await renderApp('/settings/data');
    await openItem(user, 'Exporter', 'Tout exporter');
    await user.hover(await screen.findByRole('button', { name: 'Plus d’informations' }));
    expect(await screen.findByText(/^Sans vos mails, qui restent chez votre fournisseur/)).toBeTruthy();
    await user.click(await screen.findByRole('button', { name: "Préparer l'archive" }));
    await waitFor(() => expect(dataMock.exportScopes).toEqual(['settings', 'contacts', 'calendar', 'rules']));
  });

  it('finds the job again after a reload', async () => {
    dataMock.jobs.set('job-1', { id: 'job-1', status: 'ready', progress: 100, size: 2048, error: null });
    localStorage.setItem('plimail.exportJob', 'job-1');
    const user = userEvent.setup();
    await renderApp('/settings/data');
    await openItem(user, 'Exporter', 'Tout exporter');
    expect(await screen.findByText('Archive prête (2 Ko)')).toBeTruthy();
  });
});

describe('settings data: import mbox', () => {
  async function pick(file: File) {
    const user = userEvent.setup();
    await renderApp('/settings/data');
    await openItem(user, 'Importer', 'Mails (.mbox)');
    const input = await screen.findByLabelText('Fichier : Mails (.mbox)');
    const folder = await screen.findByRole('combobox', { name: 'Dossier de destination' });
    await waitFor(() => expect(within(folder).getAllByRole('option').length).toBeGreaterThan(1));
    await user.upload(input, file);
    return user;
  }

  it('previews the count, the duplicates in the file and the ones the folder already has', async () => {
    const folderPath = 'Archive';
    dataMock.folder.set(`${perso}|${folderPath}`, new Set(['b@x']));
    const user = await pick(mbox(['a@x', 'b@x', 'a@x', null]));
    await user.selectOptions(
      await screen.findByRole('combobox', { name: 'Dossier de destination' }),
      folderPath,
    );
    await user.upload(screen.getByLabelText('Fichier : Mails (.mbox)'), mbox(['a@x', 'b@x', 'a@x', null]));
    const status = await screen.findByText('4 messages dans ce fichier');
    const box = status.closest('[role=status]') as HTMLElement;
    expect(box.textContent).toMatch(/1 déjà présent \(ignorés\)/);
    expect(box.textContent).toMatch(/1 en double dans le fichier/);
    expect(box.textContent).toMatch(/1 sans Message-ID/);
    expect(box.textContent).toMatch(/2 seront importés/);
  });

  it('imports once and never twice: a second import of the same file imports nothing', async () => {
    const file = mbox(['a@x', 'b@x', 'c@x']);
    const user = await pick(file);
    await user.click(await screen.findByRole('button', { name: 'Importer' }));
    expect(await screen.findByText('3 importés, 0 ignoré, 0 en erreur')).toBeTruthy();
    expect(dataMock.imported).toEqual(['a@x', 'b@x', 'c@x']);

    await user.upload(screen.getByLabelText('Fichier : Mails (.mbox)'), mbox(['a@x', 'b@x', 'c@x']));
    expect((await screen.findByText(/3 déjà présents/)).textContent).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Importer' }));
    expect(await screen.findByText('0 importé, 3 ignorés, 0 en erreur')).toBeTruthy();
    expect(dataMock.imported).toEqual(['a@x', 'b@x', 'c@x']);
  });

  it('reports each failed message, keeps the others, and retries only the failures', async () => {
    dataMock.rejectAt.add(2);
    const user = await pick(mbox(['a@x', 'b@x', 'c@x']));
    await user.click(await screen.findByRole('button', { name: 'Importer' }));
    expect(await screen.findByText('2 importés, 0 ignoré, 1 en erreur')).toBeTruthy();
    expect(screen.getByText('Message 2 (Mail 2) : Message mal formé')).toBeTruthy();
    dataMock.rejectAt.clear();
    await user.click(screen.getByRole('button', { name: 'Réessayer ceux en erreur' }));
    expect(await screen.findByText('3 importés, 0 ignoré, 0 en erreur')).toBeTruthy();
    expect(dataMock.imported).toEqual(['a@x', 'c@x', 'b@x']);
  });

  it('marks a whole batch failed when the server fails, loses nothing, and a retry does not duplicate', async () => {
    dataMock.failBatches = 1;
    const user = await pick(mbox(['a@x', 'b@x']));
    await user.click(await screen.findByRole('button', { name: 'Importer' }));
    expect(await screen.findByText('0 importé, 0 ignoré, 2 en erreur')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Réessayer ceux en erreur' }));
    expect(await screen.findByText('2 importés, 0 ignoré, 0 en erreur')).toBeTruthy();
    expect(dataMock.imported).toEqual(['a@x', 'b@x']);
  });

  it('sends a large message alone rather than over the batch size', async () => {
    const body = 'x'.repeat(3 * 1024 * 1024);
    const text = ['big1@x', 'big2@x', 'small@x']
      .map(
        (id, i) =>
          `From a@x.test Mon Dec  1 10:00:00 2026\nMessage-ID: <${id}>\nSubject: Mail ${i + 1}\n\n${i < 2 ? body : 'petit'}\n\n`,
      )
      .join('');
    const user = await pick(new File([text], 'boite.mbox', { type: 'application/mbox' }));
    await user.click(await screen.findByRole('button', { name: 'Importer' }));
    expect(
      await screen.findByText('3 importés, 0 ignoré, 0 en erreur', undefined, { timeout: 10_000 }),
    ).toBeTruthy();
    expect(dataMock.batches).toEqual([1, 2]);
  }, 20_000);

  it('refuses a file that holds no message', async () => {
    await pick(new File(['hello'], 'x.mbox'));
    expect(await screen.findByText(/ne contient aucun message/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Importer' })).toBeNull();
  });

  it('still imports when the duplicate check is unavailable, and says the server will skip them', async () => {
    server.use(
      http.post('*/api/mail-transfer/check', () => HttpResponse.json({ error: 'x' }, { status: 404 })),
    );
    const user = await pick(mbox(['a@x']));
    expect(await screen.findByText(/Doublons non vérifiables/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Importer' }));
    expect(await screen.findByText('1 importé, 0 ignoré, 0 en erreur')).toBeTruthy();
  });
});

describe('settings data: import ics and vcf', () => {
  it('imports an .ics into the chosen calendar and lists what failed', async () => {
    const user = userEvent.setup();
    await renderApp('/settings/data');
    await openItem(user, 'Importer', 'Agenda (.ics)');
    await user.upload(
      await screen.findByLabelText('Fichier : Agenda (.ics)'),
      new File(['BEGIN:VCALENDAR\r\nEND:VCALENDAR'], 'a.ics'),
    );
    await user.click(screen.getByRole('button', { name: 'Importer : Agenda (.ics)' }));
    expect(await screen.findByText('2 importés, 1 ignoré, 1 en erreur')).toBeTruthy();
    expect(screen.getByText('Dentiste : Sa date de début est illisible.')).toBeTruthy();
    expect(dataMock.davImports[0]?.kind).toBe('ics');
  });

  it.each([
    [404, { error: 'Not found' }, "Cette destination n'existe plus. Choisissez-en une autre."],
    [403, { error: 'read-only', code: 'read_only' }, 'Cette destination est en lecture seule.'],
    [
      400,
      { error: 'Unexpected END:VEVENT', code: 'malformed' },
      "Ce fichier n'est pas un agenda iCalendar (.ics).",
    ],
    [502, { error: 'The server answered 507' }, "Le serveur de cette destination a refusé l'import."],
  ])('says in French why the whole import was refused (%i)', async (status, body, text) => {
    server.use(http.post('*/api/calendar/calendars/:id/import', () => HttpResponse.json(body, { status })));
    const user = userEvent.setup();
    await renderApp('/settings/data');
    await openItem(user, 'Importer', 'Agenda (.ics)');
    await user.upload(
      await screen.findByLabelText('Fichier : Agenda (.ics)'),
      new File(['BEGIN:VCALENDAR\r\nEND:VCALENDAR'], 'a.ics'),
    );
    await user.click(screen.getByRole('button', { name: 'Importer : Agenda (.ics)' }));
    expect((await screen.findByRole('alert')).textContent).toBe(text);
  });

  it('refuses a file that is not an iCalendar, before sending anything', async () => {
    const user = userEvent.setup();
    await renderApp('/settings/data');
    await openItem(user, 'Importer', 'Agenda (.ics)');
    await user.upload(await screen.findByLabelText('Fichier : Agenda (.ics)'), new File(['hello'], 'a.ics'));
    expect((await screen.findByRole('alert')).textContent).toMatch(/n'est pas un agenda/);
    expect(dataMock.davImports).toEqual([]);
  });

  it('imports a .vcf into a writable address book', async () => {
    const user = userEvent.setup();
    await renderApp('/settings/data');
    await openItem(user, 'Importer', 'Contacts (.vcf)');
    await user.upload(
      await screen.findByLabelText('Fichier : Contacts (.vcf)'),
      new File(['BEGIN:VCARD\r\nEND:VCARD'], 'c.vcf'),
    );
    await user.click(screen.getByRole('button', { name: 'Importer : Contacts (.vcf)' }));
    expect(await screen.findByText('3 importés, 0 ignoré')).toBeTruthy();
    expect(dataMock.davImports).toMatchObject([{ kind: 'vcf' }]);
  });

  it('says how many cards the server refused', async () => {
    dataMock.badCards = 3;
    const user = userEvent.setup();
    await renderApp('/settings/data');
    await openItem(user, 'Importer', 'Contacts (.vcf)');
    await user.upload(
      await screen.findByLabelText('Fichier : Contacts (.vcf)'),
      new File(['BEGIN:VCARD\r\nEND:VCARD'], 'c.vcf'),
    );
    await user.click(screen.getByRole('button', { name: 'Importer : Contacts (.vcf)' }));
    expect(await screen.findByText('3 importés, 0 ignoré, 3 en erreur')).toBeTruthy();
  });
});

describe('settings data: leaving', () => {
  it('no longer offers to remove a mail account here: the account list does it', async () => {
    await renderApp('/settings/data');
    await screen.findByRole('button', { name: 'Exporter' });
    expect(screen.queryByText('Retirer un compte mail')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Retirer de Plimail : Perso' })).toBeNull();
  });

  async function openDelete() {
    const user = userEvent.setup();
    await renderApp('/settings/data');
    await user.click(await screen.findByRole('button', { name: 'Supprimer…' }));
    const dialog = await findNestedDialog();
    return { user, dialog };
  }

  it('needs the password, the two-factor code and the typed word, and says the mailboxes are not touched', async () => {
    const { user, dialog } = await openDelete();
    expect(within(dialog).getByText(/vos boîtes ne sont pas supprimées/)).toBeTruthy();
    const submit = within(dialog).getByRole('button', { name: 'Supprimer mon compte' });
    expect(submit.hasAttribute('disabled')).toBe(true);
    await user.type(within(dialog).getByLabelText('Mot de passe'), 'secret-passw0rd');
    await user.type(within(dialog).getByLabelText('Tapez « supprimer » pour confirmer'), 'supprim');
    expect(submit.hasAttribute('disabled')).toBe(true);
    await user.type(within(dialog).getByLabelText('Tapez « supprimer » pour confirmer'), 'er');
    // Two-factor is on: the code is still missing.
    expect(submit.hasAttribute('disabled')).toBe(true);
    await user.type(within(dialog).getByLabelText("Code de l'application ou code de secours"), '123456');
    expect(submit.hasAttribute('disabled')).toBe(false);
    expect(dataMock.deletions).toEqual([]);
  });

  it('asks no code when two-factor is off', async () => {
    dataMock.totp = false;
    server.use(
      http.get('*/api/auth/me', () => HttpResponse.json({ user: { ...fx.me, totpEnabled: false } })),
    );
    const { user, dialog } = await openDelete();
    expect(within(dialog).queryByLabelText("Code de l'application ou code de secours")).toBeNull();
    await user.type(within(dialog).getByLabelText('Mot de passe'), 'secret-passw0rd');
    await user.type(within(dialog).getByLabelText('Tapez « supprimer » pour confirmer'), 'supprimer');
    await user.click(within(dialog).getByRole('button', { name: 'Supprimer mon compte' }));
    expect(await screen.findByText(/Suppression programmée le 1 janvier 2027/)).toBeTruthy();
    expect(dataMock.deletions).toEqual([{ password: 'secret-passw0rd', confirmation: 'supprimer' }]);
  });

  async function fill(
    dialog: HTMLElement,
    user: ReturnType<typeof userEvent.setup>,
    password: string,
    code: string,
  ) {
    await user.type(within(dialog).getByLabelText('Mot de passe'), password);
    await user.type(within(dialog).getByLabelText("Code de l'application ou code de secours"), code);
    await user.type(within(dialog).getByLabelText('Tapez « supprimer » pour confirmer'), 'supprimer');
    await user.click(within(dialog).getByRole('button', { name: 'Supprimer mon compte' }));
  }

  it('shows a wrong password and schedules nothing', async () => {
    const { user, dialog } = await openDelete();
    await fill(dialog, user, 'nope', '123456');
    expect((await within(dialog).findByRole('alert')).textContent).toBe('Mot de passe incorrect.');
    expect(dataMock.deletion.scheduledFor).toBeNull();
  });

  it('shows a wrong code and schedules nothing', async () => {
    const { user, dialog } = await openDelete();
    await fill(dialog, user, 'secret-passw0rd', '000000');
    expect((await within(dialog).findByRole('alert')).textContent).toBe("Ce code n'est pas bon.");
    expect(dataMock.deletion.scheduledFor).toBeNull();
  });

  it('says the last administrator cannot delete their account', async () => {
    dataMock.lastAdmin = true;
    const { user, dialog } = await openDelete();
    await fill(dialog, user, 'secret-passw0rd', '123456');
    expect((await within(dialog).findByRole('alert')).textContent).toMatch(/dernier administrateur/);
    expect(dataMock.deletion.scheduledFor).toBeNull();
  });

  it('schedules the deletion with the grace period, and cancels it', async () => {
    const { user, dialog } = await openDelete();
    await fill(dialog, user, 'secret-passw0rd', '123456');
    expect(await screen.findByText(/Suppression programmée le 1 janvier 2027/)).toBeTruthy();
    expect(dataMock.deletions).toEqual([
      { password: 'secret-passw0rd', confirmation: 'supprimer', code: '123456' },
    ]);
    await user.click(screen.getByRole('button', { name: 'Annuler la suppression' }));
    expect(await screen.findByRole('button', { name: 'Supprimer…' })).toBeTruthy();
    expect(dataMock.deletion.scheduledFor).toBeNull();
  });
});
