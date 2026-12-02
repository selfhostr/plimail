// MSW handlers built from contract routes: the path and method come from the route, so a moved route moves
// its mock too.
import interUrl from '@fontsource-variable/inter/files/inter-latin-wght-normal.woff2?url';
import { route as contractRoute, type RouteId } from '@plimail/client';
import { HttpResponse, http, ws } from 'msw';
import * as fx from './fixtures.ts';
import * as mail from './mailFixtures.ts';

type Resolver = (info: { params: Record<string, string | readonly string[] | undefined> }) => unknown;

export function mock(id: RouteId, resolve: Resolver, status = 200) {
  const r = contractRoute(id);
  const method = r.method.toLowerCase() as 'get' | 'post' | 'put' | 'patch' | 'delete';
  return http[method](`*${r.path}`, ({ params }) =>
    HttpResponse.json(resolve({ params }) as never, { status }),
  );
}

function path(id: RouteId): string {
  return `*${contractRoute(id).path}`;
}

const notFound = () => HttpResponse.json({ error: 'Message not found' }, { status: 404 });

/** The mail screen's routes, on the in-memory mailbox of `mailFixtures.ts`. */
export const mailHandlers = [
  http.get(path('mail.listMessages'), ({ request }) => {
    const q = new URL(request.url).searchParams;
    return HttpResponse.json(
      mail.threadedList(new Date(), {
        accountId: q.get('accountId'),
        folder: q.get('folder'),
        offset: Number(q.get('offset') ?? 0),
        limit: Number(q.get('limit') ?? 50),
      }),
    );
  }),
  http.get(path('mail.getThread'), ({ request }) =>
    HttpResponse.json(mail.thread(new Date(), new URL(request.url).searchParams.get('id') ?? '')),
  ),
  http.get(path('mail.getMessage'), ({ params }) => {
    const m = mail.findMail(String(params.id));
    return m ? HttpResponse.json(mail.detail(new Date(), m)) : notFound();
  }),
  http.get(path('mail.getBody'), ({ params }) => {
    const m = mail.findMail(String(params.id));
    return m ? HttpResponse.json(mail.body(m)) : notFound();
  }),
  // `mail.renderBody` is not in the contract yet (asked on issue #49): its path is written out here.
  http.get('*/api/mail/messages/:id/render', ({ params, request }) => {
    const m = mail.findMail(String(params.id));
    if (!m) return new HttpResponse('Not found', { status: 404 });
    const theme = new URL(request.url).searchParams.get('theme') === 'light' ? 'light' : 'dark';
    return new HttpResponse(mail.renderDocument(m, theme, new URL(interUrl, request.url).href), {
      headers: { 'Content-Type': 'text/html; charset=utf-8' },
    });
  }),
  http.get(path('senderFavicons.get'), ({ params }) => {
    const svg = mail.faviconSvg(String(params.domain));
    return svg
      ? new HttpResponse(svg, { headers: { 'Content-Type': 'image/svg+xml' } })
      : HttpResponse.json({ error: 'Not available' }, { status: 404 });
  }),
  http.patch(path('mail.setRead'), async ({ params, request }) => {
    const id = String(params.id);
    if (!mail.findMail(id)) return notFound();
    const { read } = (await request.json()) as { read: boolean };
    mail.setRead(id, read);
    return HttpResponse.json({ ok: true, is_read: read });
  }),
  http.patch(path('mail.setStar'), async ({ params, request }) => {
    const id = String(params.id);
    if (!mail.findMail(id)) return notFound();
    const { starred } = (await request.json()) as { starred: boolean };
    mail.setStarred(id, starred);
    return HttpResponse.json({ ok: true, is_starred: starred });
  }),
  http.post(path('mail.bulkArchive'), async ({ request }) => {
    const { ids } = (await request.json()) as { ids: string[] };
    const archived = ids.filter((id) => mail.findMail(id));
    for (const id of archived) mail.removeMail(id);
    return HttpResponse.json({ ok: true, archived, noArchiveFolder: [] });
  }),
  http.delete(path('mail.deleteMessage'), ({ params }) => {
    const id = String(params.id);
    if (!mail.findMail(id)) return notFound();
    mail.removeMail(id);
    return HttpResponse.json({ ok: true });
  }),
];

/** `/ws` accepts the connection and stays quiet; tests push events through it when they need to. */
export const live = ws.link(/\/ws$/);

export const handlers = [
  live.addEventListener('connection', () => {}),
  mock('auth.me', () => ({ user: fx.me })),
  mock('accounts.list', () => fx.accounts),
  mock('mail.unreadCounts', () => fx.unreadCounts),
  mock('mail.listFolders', ({ params }) => fx.folders[String(params.id)] ?? []),
  mock('calendar.listCalendars', () => fx.calendars),
  mock('calendar.listEvents', () => ({ events: fx.upcomingEvents(new Date()) })),
  ...mailHandlers,
];
