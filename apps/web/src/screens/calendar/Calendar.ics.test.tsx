import { route } from '@plimail/client';
import { screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fx from '../../mocks/fixtures.ts';
import * as mail from '../../mocks/mailFixtures.ts';
import { server } from '../../mocks/server.ts';
import { renderApp } from '../../test/renderApp.tsx';
import { type ImportReportT, icsRoute } from './localRoutes.ts';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-01T14:20:00+01:00'));
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const week = '/calendar?week=2026-11-30';
const at = (id: Parameters<typeof route>[0]) => `*${route(id).path}`;
const user = () => userEvent.setup({ advanceTimers: () => {} });

const ics = (events: { uid: string; summary: string; start?: string }[]) =>
  [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    ...events.flatMap((e) => [
      'BEGIN:VEVENT',
      `UID:${e.uid}`,
      `SUMMARY:${e.summary}`,
      `DTSTART:${e.start ?? '20261215T090000Z'}`,
      'END:VEVENT',
    ]),
    'END:VCALENDAR',
  ].join('\r\n');

/** A server that answers an import from what the file holds: UIDs starting with "dup" are already there. */
function importing(extra: Partial<ImportReportT> = {}) {
  const sent: { calendarId: string; dryRun: boolean; ics: string }[] = [];
  server.use(
    http.post(`*${icsRoute.import.path}`, async ({ request, params }) => {
      const b = (await request.json()) as { ics: string; dryRun: boolean };
      sent.push({ calendarId: String(params.id), ...b });
      const uids = [...b.ics.matchAll(/^UID:(.*)$/gm)].map((m) => m[1] ?? '');
      const names = [...b.ics.matchAll(/^SUMMARY:(.*)$/gm)].map((m) => m[1] ?? '');
      const items = uids.map((uid, i) => ({
        uid,
        summary: names[i] ?? '',
        start: '2026-12-15T09:00:00.000Z',
        allDay: false,
        recurring: false,
        duplicate: uid.startsWith('dup'),
      }));
      const fresh = items.filter((i) => !i.duplicate).length;
      return HttpResponse.json({
        dryRun: b.dryRun,
        total: items.length,
        created: fresh,
        skipped: items.length - fresh,
        failed: [],
        items,
        ...extra,
      });
    }),
  );
  return sent;
}

async function openImport(u: ReturnType<typeof userEvent.setup>) {
  await renderApp(week);
  await u.click(await screen.findByRole('button', { name: 'Nouvel agenda' }));
  await u.click(await screen.findByRole('menuitem', { name: 'Importer un fichier .ics' }));
  return screen.findByRole('dialog', { name: 'Importer un fichier .ics' });
}

const upload = (
  dialog: HTMLElement,
  u: ReturnType<typeof userEvent.setup>,
  content: string,
  name = 'agenda.ics',
) =>
  u.upload(
    within(dialog).getByLabelText('Fichier .ics') as HTMLInputElement,
    new File([content], name, { type: 'text/calendar' }),
  );

describe('importing an .ics file', () => {
  it('shows what the file holds and which events are already there, before writing anything', async () => {
    const sent = importing();
    const u = user();
    const dialog = await openImport(u);
    await upload(
      dialog,
      u,
      ics([
        { uid: 'a', summary: 'Atelier' },
        { uid: 'dup-1', summary: 'Déjà vu' },
        { uid: 'c', summary: 'Retro' },
      ]),
    );
    const section = await within(dialog).findByRole('region', { name: 'agenda.ics' });
    expect(section.textContent).toContain(
      "3 événements dans le fichier : 2 à importer, 1 déjà dans l'agenda (même identifiant), ignoré.",
    );
    expect(within(section).getByText('Atelier')).toBeTruthy();
    expect(within(section).getByText('déjà présent')).toBeTruthy();
    // Only the preview went out.
    expect(sent.map((s) => s.dryRun)).toEqual([true]);
    expect(sent[0]?.calendarId).toBe(fx.calendars[0]?.id);
    expect(sent[0]?.ics).toContain('SUMMARY:Atelier');
  });

  it('imports on confirmation and reports', async () => {
    const sent = importing();
    const u = user();
    const dialog = await openImport(u);
    await upload(
      dialog,
      u,
      ics([
        { uid: 'a', summary: 'Atelier' },
        { uid: 'dup-1', summary: 'Déjà vu' },
      ]),
    );
    await u.click(await within(dialog).findByRole('button', { name: 'Importer 1 événement' }));
    const report = await screen.findByRole('dialog', { name: 'Import terminé' });
    expect(report.textContent).toContain('1 événement importé, 1 ignoré (déjà présent).');
    expect(sent.map((s) => s.dryRun)).toEqual([true, false]);
  });

  it('says when every event is already there, and offers nothing to import', async () => {
    importing();
    const u = user();
    const dialog = await openImport(u);
    await upload(dialog, u, ics([{ uid: 'dup-1', summary: 'Déjà vu' }]));
    expect(await within(dialog).findByText(/Rien à importer/)).toBeTruthy();
    expect((within(dialog).getByRole('button', { name: /^Importer/ }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });

  it('previews again in the calendar chosen', async () => {
    const sent = importing();
    const u = user();
    const dialog = await openImport(u);
    await upload(dialog, u, ics([{ uid: 'a', summary: 'Atelier' }]));
    await within(dialog).findByRole('region', { name: 'agenda.ics' });
    await u.selectOptions(within(dialog).getByLabelText('Agenda de destination'), 'Famille');
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]?.calendarId).toBe(fx.calendars[2]?.id);
  });

  it('refuses a file that is not a calendar, without asking the server', async () => {
    const sent = importing();
    const u = user();
    const dialog = await openImport(u);
    await upload(dialog, u, 'ceci est du texte', 'notes.txt');
    expect((await within(dialog).findByRole('alert')).textContent).toContain("n'est pas un calendrier");
    expect(sent).toHaveLength(0);
  });

  it('refuses a file over 5 MB', async () => {
    const sent = importing();
    const u = user();
    const dialog = await openImport(u);
    await upload(dialog, u, `BEGIN:VCALENDAR\r\n${'X'.repeat(5_000_001)}`);
    expect((await within(dialog).findByRole('alert')).textContent).toContain('dépasse 5 Mo');
    expect(sent).toHaveLength(0);
  });

  it('says why the server refused', async () => {
    server.use(
      http.post(`*${icsRoute.import.path}`, () =>
        HttpResponse.json({ error: 'ro', code: 'read_only' }, { status: 403 }),
      ),
    );
    const u = user();
    const dialog = await openImport(u);
    await upload(dialog, u, ics([{ uid: 'a', summary: 'Atelier' }]));
    expect((await within(dialog).findByRole('alert')).textContent).toContain('en lecture seule');
  });

  it('lists the events that failed', async () => {
    importing({ failed: [{ summary: 'Cassé', reason: 'DTSTART illisible' }] });
    const u = user();
    const dialog = await openImport(u);
    await upload(dialog, u, ics([{ uid: 'a', summary: 'Atelier' }]));
    await u.click(await within(dialog).findByRole('button', { name: 'Importer 1 événement' }));
    const report = await screen.findByRole('dialog', { name: 'Import terminé' });
    expect(report.textContent).toContain('1 en échec');
    expect(within(report).getByText('Cassé')).toBeTruthy();
    expect(within(report).getByText('DTSTART illisible')).toBeTruthy();
  });

  it('starts with the calendar whose menu was used, and not on a read-only one', async () => {
    const sent = importing();
    const u = user();
    await renderApp(week);
    await u.click(await screen.findByRole('button', { name: "Options de l'agenda Famille" }));
    await u.click(await screen.findByRole('menuitem', { name: 'Importer dans cet agenda' }));
    const dialog = await screen.findByRole('dialog', { name: 'Importer un fichier .ics' });
    await upload(dialog, u, ics([{ uid: 'a', summary: 'Atelier' }]));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]?.calendarId).toBe(fx.calendars[2]?.id);
  });
});

describe('exporting an agenda', () => {
  it('downloads the .ics of the calendar', async () => {
    const clicked: { href: string; download: string }[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      clicked.push({ href: this.getAttribute('href') ?? '', download: this.download });
    });
    const u = user();
    await renderApp(week);
    await u.click(await screen.findByRole('button', { name: "Options de l'agenda Perso" }));
    await u.click(await screen.findByRole('menuitem', { name: 'Exporter en .ics' }));
    expect(clicked).toEqual([
      { href: `/api/calendar/calendars/${fx.calendars[0]?.id}/export`, download: 'Perso.ics' },
    ]);
  });
});

describe('an .ics file in a mail', () => {
  const thread = fx.id(7001);
  function withAttachment() {
    const m = mail.findMail(thread);
    if (!m) throw new Error('no mail');
    server.use(
      http.get(at('mail.getBody'), () =>
        HttpResponse.json({
          ...mail.body(m),
          attachments: [
            {
              part: '3',
              filename: 'reunion.ics',
              type: 'text/calendar',
              size: 420,
              encoding: 'base64',
              disposition: 'attachment',
            },
          ],
        }),
      ),
      http.get(
        '*/api/mail/messages/:id/attachments/3',
        () =>
          new HttpResponse(ics([{ uid: 'mail-1', summary: 'Réunion jointe' }]), {
            headers: { 'Content-Type': 'text/calendar' },
          }),
      ),
    );
  }

  it('offers "Ajouter à l\'agenda", and reads the file from the mail', async () => {
    withAttachment();
    const sent = importing();
    const u = user();
    await renderApp(`/mail?m=${thread}`);
    await u.click(await screen.findByRole('button', { name: "Ajouter reunion.ics à l'agenda" }));
    const dialog = await screen.findByRole('dialog', { name: "Ajouter reunion.ics à l'agenda" });
    expect(await within(dialog).findByText('Réunion jointe')).toBeTruthy();
    await u.click(within(dialog).getByRole('button', { name: 'Importer 1 événement' }));
    await screen.findByRole('dialog', { name: 'Import terminé' });
    expect(sent.map((s) => s.dryRun)).toEqual([true, false]);
  });

  it('leaves it to the invitation card when the mail is an invitation', async () => {
    withAttachment();
    const { invitation } = {
      invitation: {
        key: 'k',
        uid: 'u',
        recurrenceId: null,
        sequence: 0,
        source: 'mail',
        status: 'NEEDS-ACTION',
        answeredAt: null,
        summary: 'Revue',
        location: null,
        description: null,
        allDay: false,
        start: '2026-12-03T09:00:00.000Z',
        end: '2026-12-03T10:00:00.000Z',
        timezone: null,
        isRecurring: false,
        organizer: { name: 'S', email: 's@example.org' },
        invitedAs: 'me@example.org',
        messageId: null,
        messageIds: [],
        accountId: null,
        accountEmail: null,
        accountName: null,
        eventId: null,
        calendarId: null,
        readOnly: false,
        conflicts: [],
        method: 'REQUEST',
        updated: false,
        previousStart: null,
        replier: null,
      },
    };
    server.use(http.get(at('calendar.getMessageInvitation'), () => HttpResponse.json({ invitation })));
    await renderApp(`/mail?m=${thread}`);
    expect(await screen.findByRole('region', { name: 'Invitation' })).toBeTruthy();
    // The file is reached from the shortcuts under the header and from the foot of the mail, neither of
    // which offers to add it.
    const shortcuts = await screen.findByRole('list', { name: 'Raccourcis vers les fichiers' });
    expect(within(shortcuts).getByRole('link', { name: /reunion\.ics/ })).toBeTruthy();
    expect(screen.getAllByRole('link', { name: /reunion\.ics/ })).toHaveLength(2);
    expect(screen.queryByRole('button', { name: "Ajouter reunion.ics à l'agenda" })).toBeNull();
  });

  it('offers nothing on another attachment', async () => {
    await renderApp(`/mail?m=${thread}`);
    await screen.findByRole('button', { name: /^Aperçu de capture\.png/ });
    expect(screen.queryByRole('button', { name: /à l'agenda/ })).toBeNull();
  });
});

describe('opening an event from a search', () => {
  const found = () =>
    ({ ...fx.mockupWeekEvents()[5], upcoming: true }) as ReturnType<typeof fx.mockupWeekEvents>[number] & {
      upcoming: boolean;
    };

  it('brings up the details of the event chosen', async () => {
    server.use(
      http.get(at('calendar.searchEvents'), () => HttpResponse.json({ events: [found()], truncated: false })),
    );
    const u = user();
    const { router } = await renderApp(week);
    await u.click(screen.getByRole('button', { name: 'Rechercher' }));
    await u.type(screen.getByRole('searchbox', { name: "Rechercher dans l'agenda" }), 'dent');
    await u.click(await screen.findByRole('button', { name: /Dentiste/ }));
    expect(await screen.findByRole('dialog', { name: 'Dentiste' })).toBeTruthy();
    expect(router.state.location.search).toEqual({ week: '2026-12-03' });
  });

  it('goes to the week, not the month, so that the event is not crowded out of its cell', async () => {
    server.use(
      http.get(at('calendar.searchEvents'), () => HttpResponse.json({ events: [found()], truncated: false })),
    );
    const u = user();
    const { router } = await renderApp(`${week}&view=month`);
    await u.click(screen.getByRole('button', { name: 'Rechercher' }));
    await u.type(screen.getByRole('searchbox', { name: "Rechercher dans l'agenda" }), 'dent');
    await u.click(await screen.findByRole('button', { name: /Dentiste/ }));
    await screen.findByRole('dialog', { name: 'Dentiste' });
    expect(router.state.location.search.view).toBeUndefined();
  });

  it('opens the event of an address that asks for it (the palette), once', async () => {
    const e = fx.mockupWeekEvents()[5];
    const { router } = await renderApp(`${week}&open=${encodeURIComponent(e?.id ?? '')}`);
    expect(await screen.findByRole('dialog', { name: 'Dentiste' })).toBeTruthy();
    await waitFor(() => expect(router.state.location.search).toEqual({ week: '2026-11-30' }));
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
  });

  it('shows nothing for an event that is not in the week', async () => {
    await renderApp(`${week}&open=nope`);
    await screen.findByRole('button', { name: /Dentiste/ });
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
