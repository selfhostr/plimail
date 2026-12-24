import { screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fx from '../../mocks/fixtures.ts';
import { server } from '../../mocks/server.ts';
import { renderApp } from '../../test/renderApp.tsx';
import { type ShareT, shRoutes } from './localRoutes.ts';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-01T14:20:00+01:00'));
});
afterEach(() => vi.useRealTimers());

const at = (path: string) => `*${path}`;
const user = () => userEvent.setup({ advanceTimers: () => {} });

const sophie: ShareT = {
  id: 's1',
  kind: 'user',
  email: 'sophie@example.org',
  name: 'Sophie Martin',
  permission: 'write',
  status: 'active',
};

/** A mock server for one calendar's shares; every call is recorded. */
function sharing(initial: ShareT[] = [sophie], link: { url: string; createdAt: string } | null = null) {
  let shares = [...initial];
  let publicLink = link;
  const calls: string[] = [];
  const bodies: Record<string, unknown>[] = [];
  server.use(
    http.get(at(shRoutes.list.path), () => HttpResponse.json({ shares, publicLink })),
    http.post(at(shRoutes.add.path), async ({ request }) => {
      const b = (await request.json()) as { email: string; permission: 'read' | 'write' };
      bodies.push(b);
      calls.push('add');
      const s: ShareT = {
        id: 'n',
        kind: 'email',
        email: b.email,
        name: null,
        permission: b.permission,
        status: 'pending',
      };
      shares = [...shares, s];
      return HttpResponse.json(s);
    }),
    http.patch(at(shRoutes.update.path), async ({ request, params }) => {
      const b = (await request.json()) as { permission: 'read' | 'write' };
      bodies.push(b);
      calls.push(`update ${String(params.shareId)}`);
      shares = shares.map((s) => (s.id === params.shareId ? { ...s, permission: b.permission } : s));
      return HttpResponse.json(shares[0]);
    }),
    http.delete(at(shRoutes.remove.path), ({ params }) => {
      calls.push(`remove ${String(params.shareId)}`);
      shares = shares.filter((s) => s.id !== params.shareId);
      return HttpResponse.json({ ok: true });
    }),
    http.put(at(shRoutes.createLink.path), () => {
      calls.push('createLink');
      publicLink = { url: 'https://mail.example.org/ics/abc.ics', createdAt: '2026-12-03T09:00:00.000Z' };
      return HttpResponse.json(publicLink);
    }),
    http.delete(at(shRoutes.revokeLink.path), () => {
      calls.push('revokeLink');
      publicLink = null;
      return HttpResponse.json({ ok: true });
    }),
  );
  return { calls, bodies };
}

async function openShare(u: ReturnType<typeof userEvent.setup>, calendar = 'Perso') {
  await renderApp('/calendar?week=2026-11-30');
  await u.click(await screen.findByRole('button', { name: `Options de l'agenda ${calendar}` }));
  await u.click(await screen.findByRole('menuitem', { name: 'Partager' }));
  return screen.findByRole('dialog', { name: `Partager ${calendar}` });
}

describe('sharing a calendar', () => {
  it('lists who it is shared with, and their right', async () => {
    sharing();
    const dialog = await openShare(user());
    expect(await within(dialog).findByText('Sophie Martin')).toBeTruthy();
    expect((within(dialog).getByLabelText('Droit de Sophie Martin') as HTMLSelectElement).value).toBe(
      'write',
    );
  });

  it('says who else proved the address, and gives them the calendar when its owner says so', async () => {
    const bodies: unknown[] = [];
    const share = {
      id: 's1',
      kind: 'user' as const,
      email: 'info@example.org',
      name: 'Sophie Martin',
      permission: 'read' as const,
      status: 'active' as const,
    };
    let newHolder: { name: string | null } | undefined = { name: null };
    server.use(
      http.get(at(shRoutes.list.path), () =>
        HttpResponse.json({ shares: [{ ...share, ...(newHolder ? { newHolder } : {}) }], publicLink: null }),
      ),
      http.patch(at(shRoutes.update.path), async ({ request }) => {
        bodies.push(await request.json());
        newHolder = undefined;
        return HttpResponse.json({ ...share, status: 'pending' });
      }),
    );
    const u = user();
    const dialog = await openShare(u);
    expect(await within(dialog).findByText(/Quelqu'un d'autre a aussi prouvé cette adresse\./)).toBeTruthy();
    await u.click(within(dialog).getByRole('button', { name: "Lui donner l'agenda" }));
    await waitFor(() => expect(bodies).toEqual([{ permission: 'read', toNewHolder: true }]));
    await waitFor(() => expect(within(dialog).queryByText(/a aussi prouvé/)).toBeNull());
  });

  it('offers no sharing on a read-only calendar', async () => {
    server.use(
      http.get('*/api/calendar/calendars', () =>
        HttpResponse.json(fx.calendars.map((c) => ({ ...c, readOnly: true }))),
      ),
    );
    const u = user();
    await renderApp('/calendar?week=2026-11-30');
    await u.click(await screen.findByRole('button', { name: "Options de l'agenda Perso" }));
    await screen.findByRole('menuitem', { name: 'Renommer' });
    expect(screen.queryByRole('menuitem', { name: 'Partager' })).toBeNull();
  });

  it('shares with an address, with the right chosen', async () => {
    const { bodies } = sharing([]);
    const u = user();
    const dialog = await openShare(u);
    const send = within(dialog).getByRole('button', { name: 'Partager' });
    expect((send as HTMLButtonElement).disabled).toBe(true);
    await u.type(within(dialog).getByLabelText('Ajouter une personne'), 'ami@example.com');
    await u.selectOptions(within(dialog).getByLabelText('Droit'), 'write');
    await u.click(send);
    await waitFor(() => expect(bodies).toEqual([{ email: 'ami@example.com', permission: 'write' }]));
    expect(await within(dialog).findByText(/ami@example\.com/)).toBeTruthy();
  });

  it('suggests the account of the instance for a whole address (B5: nothing less is searched)', async () => {
    server.use(
      http.get(at(shRoutes.targets.path), () =>
        HttpResponse.json({ users: [{ name: 'Léa Rochat', email: 'lea@example.org' }] }),
      ),
    );
    sharing([]);
    const u = user();
    const dialog = await openShare(u);
    await u.type(within(dialog).getByLabelText('Ajouter une personne'), 'lea@example.org');
    await u.click(await within(dialog).findByRole('button', { name: /Léa Rochat/ }));
    expect((within(dialog).getByLabelText('Ajouter une personne') as HTMLInputElement).value).toBe(
      'lea@example.org',
    );
  });

  it('says so when the calendar is already shared with the address', async () => {
    sharing();
    server.use(http.post(at(shRoutes.add.path), () => HttpResponse.json({ error: 'dup' }, { status: 409 })));
    const u = user();
    const dialog = await openShare(u);
    await u.type(within(dialog).getByLabelText('Ajouter une personne'), 'x@example.com');
    await u.click(within(dialog).getByRole('button', { name: 'Partager' }));
    expect((await within(dialog).findByRole('alert')).textContent).toContain('déjà partagé');
  });

  it('changes a right and removes a share', async () => {
    const { calls, bodies } = sharing();
    const u = user();
    const dialog = await openShare(u);
    await u.selectOptions(await within(dialog).findByLabelText('Droit de Sophie Martin'), 'read');
    await waitFor(() => expect(bodies).toEqual([{ permission: 'read' }]));
    await u.click(within(dialog).getByRole('button', { name: 'Retirer le partage avec Sophie Martin' }));
    await waitFor(() => expect(calls).toContain('remove s1'));
    expect(await within(dialog).findByText("Cet agenda n'est partagé avec personne.")).toBeTruthy();
  });

  it('creates the public link, shows it, and revokes it after a confirmation', async () => {
    const { calls } = sharing([]);
    const u = user();
    const dialog = await openShare(u);
    await u.click(await within(dialog).findByRole('button', { name: 'Créer un lien public' }));
    const field = (await within(dialog).findByLabelText('Adresse du lien public')) as HTMLInputElement;
    expect(field.value).toBe('https://mail.example.org/ics/abc.ics');
    expect(field.readOnly).toBe(true);
    await u.click(within(dialog).getByRole('button', { name: 'Révoquer le lien' }));
    expect(calls).not.toContain('revokeLink');
    const confirm = await screen.findByRole('alertdialog', { name: 'Révoquer le lien' });
    await u.click(within(confirm).getByRole('button', { name: 'Révoquer' }));
    await waitFor(() => expect(calls).toContain('revokeLink'));
    expect(await within(dialog).findByRole('button', { name: 'Créer un lien public' })).toBeTruthy();
  });

  it('says when the shares cannot be read', async () => {
    server.use(http.get(at(shRoutes.list.path), () => HttpResponse.json({ error: 'x' }, { status: 404 })));
    const dialog = await openShare(user());
    expect((await within(dialog).findByRole('alert')).textContent).toContain(
      'Impossible de lire les partages',
    );
  });
});

describe('calendars shared with me', () => {
  it('shows what the owner proved beside the name they chose, and a user name as such', async () => {
    const calendars = [
      { ...mine[0], ownerEmailVerified: true },
      { ...mine[1], ownerName: 'Marie Dupont', ownerEmail: 'marie@corp.example', ownerEmailVerified: false },
    ];
    server.use(http.get(at(shRoutes.sharedWithMe.path), () => HttpResponse.json({ calendars })));
    await renderApp('/calendar?week=2026-11-30');
    expect(await screen.findByText('de Marc Dubois (marc@example.org)')).toBeTruthy();
    expect(screen.getByText('de Marie Dupont (utilisateur « marie@corp.example »)')).toBeTruthy();
  });

  const mine = [
    {
      id: 'w1',
      calendarId: 'c1',
      name: 'Équipe',
      color: '#a36bff',
      ownerName: 'Marc Dubois',
      ownerEmail: 'marc@example.org',
      permission: 'read' as const,
      status: 'active' as const,
    },
    {
      id: 'w2',
      calendarId: 'c2',
      name: 'Vacances',
      color: '#2cc4d6',
      ownerName: null,
      ownerEmail: 'lea@example.org',
      permission: 'write' as const,
      status: 'pending' as const,
    },
  ];

  it('shows them with the owner and the right, and answers a pending one', async () => {
    const answers: unknown[] = [];
    server.use(
      http.get(at(shRoutes.sharedWithMe.path), () => HttpResponse.json({ calendars: mine })),
      http.post(at(shRoutes.answer.path), async ({ request }) => {
        answers.push(await request.json());
        return HttpResponse.json({ ok: true });
      }),
    );
    const u = user();
    await renderApp('/calendar?week=2026-11-30');
    const region = await screen.findByRole('region', { name: 'Partagés avec moi' });
    expect(region.textContent).toContain('de Marc Dubois');
    expect(region.textContent).toContain('de lea@example.org');
    expect(within(region).getByText('Lecture')).toBeTruthy();
    await u.click(within(region).getByRole('button', { name: 'Accepter' }));
    await waitFor(() => expect(answers).toEqual([{ accept: true }]));
  });

  it('stops following one', async () => {
    const left: string[] = [];
    server.use(
      http.get(at(shRoutes.sharedWithMe.path), () => HttpResponse.json({ calendars: mine })),
      http.delete(at(shRoutes.leave.path), ({ params }) => {
        left.push(String(params.id));
        return HttpResponse.json({ ok: true });
      }),
    );
    const u = user();
    await renderApp('/calendar?week=2026-11-30');
    await u.click(await screen.findByRole('button', { name: 'Ne plus suivre Équipe' }));
    await waitFor(() => expect(left).toEqual(['w1']));
  });

  it('shows nothing when nothing is shared', async () => {
    await renderApp('/calendar?week=2026-11-30');
    await screen.findByRole('button', { name: "Options de l'agenda Perso" });
    expect(screen.queryByRole('region', { name: 'Partagés avec moi' })).toBeNull();
  });
});
