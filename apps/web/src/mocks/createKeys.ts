// What the server does with the key of a creation (specs/api/calendar.md#create-keys), for the mocks that create.
import { CREATE_KEY_HEADER } from '@plimail/contract';
import { HttpResponse } from 'msw';

type Kind = 'event' | 'contact' | 'card';
type Made = { id: string; answer: object };
type Row = Made & { kind: Kind; content: string; gone: boolean };

const rows = new Map<string, Row>();

/** The item was deleted: its key says so from then on. */
export function forgetCreated(id: string) {
  for (const row of rows.values()) if (row.id === id) row.gone = true;
}

const refused = (code: string, id?: string) =>
  HttpResponse.json({ error: code, code, ...(id ? { id } : {}) }, { status: 409 });

/** Creates once for each key; `body` with what else makes the item, such as its address book. */
export function createOnceFor(request: Request, kind: Kind, body: unknown, make: () => Made): Response {
  const key = request.headers.get(CREATE_KEY_HEADER);
  const status = kind === 'event' ? 200 : 201;
  if (!key) return HttpResponse.json(make().answer, { status });
  const content = JSON.stringify(body);
  const row = rows.get(key);
  if (row) {
    if (row.kind !== kind) return refused('create_changed');
    if (row.gone) return refused('create_gone');
    if (row.content !== content) return refused('create_changed', row.id);
    return HttpResponse.json(row.answer, { status });
  }
  const made = make();
  rows.set(key, { ...made, kind, content, gone: false });
  return HttpResponse.json(made.answer, { status });
}
