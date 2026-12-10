// MSW handlers of the labels (specs/api/labels.md) on the in-memory mailbox of `mailFixtures.ts`. Mail in a
// folder called Sent stands for a folder that cannot keep IMAP keywords: labelling it fails `unsupported`.
import { route as contractRoute, type RouteId } from '@plimail/client';
import { HttpResponse, http } from 'msw';
import * as mail from './mailFixtures.ts';

const path = (id: RouteId) => `*${contractRoute(id).path}`;
const notFound = () => HttpResponse.json({ error: 'Label not found' }, { status: 404 });
const state = mail.flagsState;

/** A folder that cannot keep keywords: the server refuses the label there. */
export const NO_KEYWORD_FOLDER = 'Sent';

let counter = 0;

export const labelHandlers = [
  http.get(path('labels.list'), () => HttpResponse.json({ labels: state.labelDefs })),
  http.post(path('labels.create'), async ({ request }) => {
    const body = (await request.json()) as { name?: string; color?: string };
    const name = (body.name ?? '').trim();
    if (!name) return HttpResponse.json({ error: 'Invalid label' }, { status: 400 });
    if (state.labelDefs.some((l) => l.name.toLowerCase() === name.toLowerCase())) {
      return HttpResponse.json({ error: 'A label with this name already exists' }, { status: 409 });
    }
    counter += 1;
    const label = {
      id: `7d1a0000-0000-4000-8000-0000000001${String(counter).padStart(2, '0')}`,
      name,
      color: body.color ?? '#3b82f6',
      keyword: `$plimail_${String(counter).padStart(12, '0')}`,
      created_at: new Date().toISOString(),
    };
    state.labelDefs.push(label);
    return HttpResponse.json({ label }, { status: 201 });
  }),
  http.patch(path('labels.update'), async ({ params, request }) => {
    const label = state.labelDefs.find((l) => l.id === params.id);
    if (!label) return notFound();
    const body = (await request.json()) as { name?: string; color?: string };
    const name = body.name?.trim();
    if (
      name &&
      state.labelDefs.some((l) => l.id !== label.id && l.name.toLowerCase() === name.toLowerCase())
    ) {
      return HttpResponse.json({ error: 'A label with this name already exists' }, { status: 409 });
    }
    if (name) label.name = name;
    if (body.color) label.color = body.color;
    return HttpResponse.json({ label });
  }),
  http.delete(path('labels.delete'), ({ params }) => {
    const at = state.labelDefs.findIndex((l) => l.id === params.id);
    if (at < 0) return notFound();
    state.labelDefs.splice(at, 1);
    for (const [id, ids] of state.labels) {
      state.labels.set(
        id,
        ids.filter((l) => l !== params.id),
      );
    }
    return HttpResponse.json({ ok: true });
  }),
  http.post(path('labels.apply'), async ({ request }) => {
    const body = (await request.json()) as { ids: string[]; add?: string[]; remove?: string[] };
    const known = new Set(state.labelDefs.map((l) => l.id));
    if ([...(body.add ?? []), ...(body.remove ?? [])].some((id) => !known.has(id))) return notFound();
    const updated: string[] = [];
    const failed: Array<{ id: string; reason: 'not_found' | 'unsupported' }> = [];
    for (const id of body.ids) {
      const m = mail.findMail(id);
      if (!m) {
        failed.push({ id, reason: 'not_found' });
        continue;
      }
      if (mail.folderOf(m) === NO_KEYWORD_FOLDER) {
        failed.push({ id, reason: 'unsupported' });
        continue;
      }
      const now = (state.labels.get(id) ?? []).filter((l) => !body.remove?.includes(l));
      for (const l of body.add ?? []) if (!now.includes(l)) now.push(l);
      state.labels.set(id, now);
      updated.push(id);
    }
    return HttpResponse.json({ ok: true, updated, failed });
  }),
];
