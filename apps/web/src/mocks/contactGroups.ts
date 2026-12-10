// The contact groups of the app (`contactGroups.*`) on an in-memory store, for the contacts screen and its tests.
import { HttpResponse, http } from 'msw';

type Group = { id: string; name: string; members: string[] };

let groups: Group[] = [];
let next = 1;

export const resetContactGroups = () => {
  groups = [];
  next = 1;
};

/** Seeds a group for a test: `members` are contact ids of `contacts.list`. */
export function seedContactGroup(name: string, members: string[] = []): string {
  const id = `00000000-0000-4000-9000-${String(next++).padStart(12, '0')}`;
  groups.push({ id, name, members });
  return id;
}

const stamp = '2026-01-01T00:00:00.000Z';
const summary = (g: Group) => ({
  id: g.id,
  name: g.name,
  source: 'local' as const,
  member_count: g.members.length,
  created_at: stamp,
  updated_at: stamp,
});
const detail = (g: Group) => ({
  id: g.id,
  name: g.name,
  source: 'local' as const,
  members: g.members.map((id) => ({ id, display_name: null, primary_email: null, has_contact_photo: false })),
});
const gone = () => HttpResponse.json({ error: 'Group not found' }, { status: 404 });
const find = (id: unknown) => groups.find((g) => g.id === id);

export const contactGroupHandlers = [
  http.get('*/api/contact-groups', () => HttpResponse.json({ groups: groups.map(summary) })),
  http.get('*/api/contact-groups/suggest', () => HttpResponse.json({ groups: [] })),
  http.get('*/api/contact-groups/:id', ({ params }) => {
    const g = find(params.id);
    return g ? HttpResponse.json(detail(g)) : gone();
  }),
  http.post('*/api/contact-groups', async ({ request }) => {
    const { name } = (await request.json()) as { name: string };
    if (groups.some((g) => g.name.toLowerCase() === name.toLowerCase())) {
      return HttpResponse.json({ error: 'A group with that name already exists' }, { status: 409 });
    }
    const id = seedContactGroup(name);
    return HttpResponse.json(summary(find(id) as Group), { status: 201 });
  }),
  http.patch('*/api/contact-groups/:id', async ({ request, params }) => {
    const g = find(params.id);
    if (!g) return gone();
    g.name = ((await request.json()) as { name: string }).name;
    return HttpResponse.json(summary(g));
  }),
  http.delete('*/api/contact-groups/:id', ({ params }) => {
    if (!find(params.id)) return gone();
    groups = groups.filter((g) => g.id !== params.id);
    return HttpResponse.json({ ok: true });
  }),
  http.post('*/api/contact-groups/:id/members', async ({ request, params }) => {
    const g = find(params.id);
    if (!g) return gone();
    const { contactIds } = (await request.json()) as { contactIds: string[] };
    for (const c of contactIds) if (!g.members.includes(c)) g.members.push(c);
    return HttpResponse.json(detail(g));
  }),
  http.delete('*/api/contact-groups/:id/members/:contactId', ({ params }) => {
    const g = find(params.id);
    if (!g) return gone();
    g.members = g.members.filter((c) => c !== params.contactId);
    return HttpResponse.json({ ok: true });
  }),
];
