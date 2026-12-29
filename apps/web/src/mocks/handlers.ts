// MSW handlers built from contract routes: the path and method come from the route, so a moved route moves
// its mock too.
import interUrl from '@fontsource-variable/inter/files/inter-latin-wght-normal.woff2?url';
import { route as contractRoute, type RouteId } from '@plimail/client';
import { HttpResponse, http, ws } from 'msw';
import { bookRoutes } from '../screens/contacts/routes.ts';
import { messageByMessageId, taskRoutes } from '../screens/tasks/contract.ts';
import { accountRef } from '../settings/system/diagnostics.ts';
import { adminHandlers } from './admin.ts';
import { aiChatHandlers } from './aiChat.ts';
import { aiHandlers } from './aiFixtures.ts';
import { authHandlers } from './authHandlers.ts';
import { calendarMoreHandlers } from './calendarMore.ts';
import { chatHandlers, setChatBroadcaster } from './chat.ts';
import { chatBotsHandlers } from './chatBots.ts';
import { chatDecorationsHandlers } from './chatDecorations.ts';
import { chatRoomsHandlers } from './chatRooms.ts';
import { chatTranscriptionHandlers } from './chatTranscription.ts';
import { composeHandlers, signatureSwitch } from './compose.ts';
import { contactGroupHandlers } from './contactGroups.ts';
import * as cx from './contactsFixtures.ts';
import { createOnceFor, forgetCreated } from './createKeys.ts';
import * as fx from './fixtures.ts';
import { inlineImageHandlers, withInlineUrls } from './inlineImages.ts';
import { labelHandlers } from './labels.ts';
import { mailActionHandlers } from './mailActions2.ts';
import { mailExtraHandlers } from './mailExtras.ts';
import * as mail from './mailFixtures.ts';
import { newsletterHandlers } from './newsletters.ts';
import { notifyRulesHandlers, withNotificationFolders } from './notifyRules.ts';
import { echoFlags, listAccounts, onboardingHandlers, setBroadcaster } from './onboardingMock.ts';
import * as perf from './perfFixtures.ts';
import { personHandlers } from './personAccounts.ts';
import { applyPreferencesPatch } from './preferences.ts';
import { promotionsHandlers } from './promotions.ts';
import { qrHandlers } from './qrHandlers.ts';
import * as reactions from './reactions.ts';
import { searchContacts } from './safetyFixtures.ts';
import { settingsHandlers } from './settings/index.ts';
import { pgpRawHandlers } from './settings/pgp.ts';
import { syncHandlers, syncSocket } from './syncStatusFixtures.ts';
import * as tasksFx from './tasksFixtures.ts';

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
  // Without `q` it is the contacts screen listing everything: those tests bring their own `contacts.list`.
  http.get(path('contacts.list'), ({ request }) => {
    const q = new URL(request.url).searchParams.get('q');
    return HttpResponse.json(q === null ? { contacts: [], total: 0 } : searchContacts(q));
  }),
  http.get(path('mail.listMessages'), ({ request }) => {
    const q = new URL(request.url).searchParams;
    if (q.get('folder') === 'Snoozed') return HttpResponse.json(mail.snoozedList(new Date()));
    const query = {
      accountId: q.get('accountId'),
      folder: q.get('folder'),
      category: q.get('category'),
      label: q.get('label'),
      offset: Number(q.get('offset') ?? 0),
      limit: Number(q.get('limit') ?? 50),
    };
    if (q.get('conversations') === 'true' && !perf.active())
      return HttpResponse.json(mail.conversationList(new Date(), query));
    // Without `threaded=true` the server answers one row per message (the perf mailbox stays threaded).
    if (q.get('threaded') !== 'true' && !perf.active())
      return HttpResponse.json(mail.flatList(new Date(), query));
    return HttpResponse.json((perf.active() ? perf.threadedList : mail.threadedList)(new Date(), query));
  }),
  http.get(path('mail.getThread'), ({ request }) =>
    HttpResponse.json(
      (perf.active() ? perf.thread : mail.thread)(
        new Date(),
        new URL(request.url).searchParams.get('id') ?? '',
      ),
    ),
  ),
  http.get(path('mail.getMessage'), ({ params }) => {
    if (perf.has(String(params.id))) return HttpResponse.json(perf.detail(new Date(), String(params.id)));
    const m = mail.findMail(String(params.id));
    return m ? HttpResponse.json(mail.detail(new Date(), m)) : notFound();
  }),
  http.get(path('mail.getBody'), ({ params, request }) => {
    if (perf.has(String(params.id))) return HttpResponse.json(perf.body(String(params.id)));
    const m = mail.findMail(String(params.id));
    if (!m) return notFound();
    const b = mail.body(m);
    const urls = new URL(request.url).searchParams.get('inlineImages') === 'url';
    return HttpResponse.json({ ...b, html: b.html === null ? null : withInlineUrls(b.html, urls) });
  }),
  http.get(path('mail.getAttachmentScan'), ({ params }) => {
    if (perf.has(String(params.id))) return HttpResponse.json({ attachments: [] });
    const m = mail.findMail(String(params.id));
    return m ? HttpResponse.json(mail.attachmentScan(m)) : notFound();
  }),
  http.get(`*${contractRoute('mail.renderBody').path}`, ({ params, request }) => {
    const q = new URL(request.url).searchParams;
    const theme = q.get('theme') === 'light' ? 'light' : 'dark';
    const large = perf.renderDocument(String(params.id), theme);
    if (large) return new HttpResponse(large, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
    const m = mail.findMail(String(params.id));
    if (!m) return new HttpResponse('Not found', { status: 404 });
    const images = q.get('remoteImages') === '1';
    const doc = mail.renderDocument(m, theme, new URL(interUrl, request.url).href, images);
    return new HttpResponse(withInlineUrls(doc, q.get('inlineImages') === 'url'), {
      headers: { 'Content-Type': 'text/html; charset=utf-8' },
    });
  }),
  http.get(path('senderFavicons.get'), ({ params }) => {
    const svg = mail.faviconSvg(String(params.domain));
    return svg
      ? new HttpResponse(svg, { headers: { 'Content-Type': 'image/svg+xml' } })
      : HttpResponse.json({ error: 'Not available' }, { status: 404 });
  }),
  http.get(path('mail.categoryCounts'), ({ request }) =>
    HttpResponse.json(mail.categoryCounts(new URL(request.url).searchParams.get('accountId'))),
  ),
  http.get(path('search.messages'), ({ request }) => {
    const q = new URL(request.url).searchParams;
    const text = q.get('q') ?? '';
    if (!text.trim()) return HttpResponse.json({ messages: [] });
    return HttpResponse.json(
      mail.searchResults(new Date(), text, {
        accountId: q.get('accountId'),
        folder: q.get('folder'),
        offset: Number(q.get('offset') ?? 0),
        limit: Number(q.get('limit') ?? 50),
      }),
    );
  }),
  http.get(path('mail.getReactions'), ({ params }) => {
    const messageId = String(params.id);
    return mail.findMail(messageId) || perf.has(messageId)
      ? HttpResponse.json({ reactions: reactions.reactionsOf(messageId) })
      : notFound();
  }),
  http.post(path('mailSend.sendReaction'), async ({ request }) => {
    const { messageId, emoji } = (await request.json()) as { messageId: string; emoji: string };
    if (!mail.findMail(messageId)) return notFound();
    reactions.addReaction(messageId, emoji);
    return HttpResponse.json({ ok: true, emoji });
  }),
  http.patch(path('mail.setRead'), async ({ params, request }) => {
    const id = String(params.id);
    const { read } = (await request.json()) as { read: boolean };
    if (perf.has(id)) perf.setRead(id, read);
    else if (mail.findMail(id)) mail.setRead(id, read);
    else return notFound();
    echoFlags([id], { is_read: read }, true, (m) => mail.findMail(m)?.account.id);
    return HttpResponse.json({ ok: true, is_read: read });
  }),
  http.patch(path('mail.setStar'), async ({ params, request }) => {
    const id = String(params.id);
    const { starred } = (await request.json()) as { starred: boolean };
    if (perf.has(id)) perf.setStarred(id, starred);
    else if (mail.findMail(id)) mail.setStarred(id, starred);
    else return notFound();
    echoFlags([id], { is_starred: starred }, true, (m) => mail.findMail(m)?.account.id);
    return HttpResponse.json({ ok: true, is_starred: starred });
  }),
  http.post(path('mail.bulkArchive'), async ({ request }) => {
    const { ids } = (await request.json()) as { ids: string[] };
    const archived = ids.filter((id) => mail.findMail(id));
    for (const id of archived) mail.removeMail(id);
    return HttpResponse.json({ ok: true, archived, noArchiveFolder: [] });
  }),
  // A conversation of a folder, found from its thread and folder as the server does: every mail of it there moves.
  ...(['archiveThreads', 'trashThreads'] as const).map((which) =>
    http.post(path(`mail.${which}`), async ({ request }) => {
      const { threads } = (await request.json()) as { threads: mail.ThreadInFolder[] };
      const to = which === 'archiveThreads' ? 'Archive' : 'Trash';
      const done = threads.map((t) => {
        const ids = mail.threadInFolder(t);
        for (const id of ids) mail.moveMail(id, to);
        return { threadId: t.threadId, folder: t.folder, accountId: t.accountId ?? null, ids, moved: ids };
      });
      return HttpResponse.json(
        which === 'archiveThreads'
          ? { ok: true, threads: done, noArchiveFolder: [] }
          : { ok: true, threads: done },
      );
    }),
  ),
  http.post(path('mail.moveThreads'), async ({ request }) => {
    const { threads, folder } = (await request.json()) as { threads: mail.ThreadInFolder[]; folder: string };
    const done = threads.map((t) => {
      const ids = mail.threadInFolder(t);
      for (const id of ids) mail.moveMail(id, folder);
      return { threadId: t.threadId, folder: t.folder, accountId: t.accountId ?? null, ids, moved: ids };
    });
    return HttpResponse.json({ ok: true, threads: done });
  }),
  http.delete(path('mail.deleteMessage'), ({ params }) => {
    const id = String(params.id);
    if (!mail.findMail(id)) return notFound();
    mail.removeMail(id);
    return HttpResponse.json({ ok: true });
  }),
  ...promotionsHandlers,
  ...newsletterHandlers,
  ...mailExtraHandlers,
  ...mailActionHandlers,
];

/**
 * `/ws` accepts the connection, says `connected` as the hub does, then stays quiet; tests push events
 * through it when they need to. A page that sets `window.__mockWsDown` before it loads has every connection
 * closed at once instead (the "Reconnexion…" banner in Playwright).
 */
export const live = ws.link(/\/ws$/);
setBroadcaster((message) => live.broadcast(message));
setChatBroadcaster((message) => live.broadcast(message));

function tasksHandlers() {
  const path = (r: { path: string }) => `*${r.path}`;
  const echo = (body: unknown, status = 200) => HttpResponse.json(body as never, { status });
  const missing = () => HttpResponse.json({ error: 'Not found' }, { status: 404 });
  return [
    http.get(path(taskRoutes.listLists), () => echo({ lists: tasksFx.lists, errors: [] })),
    http.get(path(taskRoutes.listTasks), ({ params }) => {
      const list = tasksFx.lists.find((l) => l.id === params.id);
      return list ? echo({ tasks: tasksFx.tasksOfList(list.id), invalid: 0 }) : missing();
    }),
    http.post(path(taskRoutes.createTask), async ({ params, request }) => {
      const { summary, due, ...extra } = (await request.json()) as { summary: string; due?: never } & Record<
        string,
        never
      >;
      return echo(tasksFx.addTask(String(params.id), summary, due ?? null, extra), 201);
    }),
    http.put(path(taskRoutes.updateTask), async ({ params, request }) => {
      const { etag: _etag, ...patch } = (await request.json()) as Record<string, unknown>;
      const task = tasksFx.updateTask(String(params.id), patch);
      return task ? echo(task) : missing();
    }),
    http.post(path(taskRoutes.completeTask), ({ params }) => {
      const task = tasksFx.updateTask(String(params.id), {
        status: 'COMPLETED',
        completed: new Date().toISOString(),
      });
      return task ? echo({ ...task, advanced: false }) : missing();
    }),
    http.delete(path(taskRoutes.deleteTask), ({ params }) =>
      tasksFx.removeTask(String(params.id)) ? echo({ ok: true }) : missing(),
    ),
    http.post(path(taskRoutes.createList), async ({ request }) => {
      const body = (await request.json()) as { name: string; accountId?: string };
      return echo(tasksFx.addList(body.name, body.accountId), 201);
    }),
    http.put(path(taskRoutes.renameList), async ({ params, request }) => {
      const body = (await request.json()) as { name: string };
      const list = tasksFx.renameList(String(params.id), body.name);
      return list ? echo(list) : missing();
    }),
    http.delete(path(taskRoutes.deleteList), ({ params }) =>
      tasksFx.deleteList(String(params.id)) ? echo({ ok: true }) : missing(),
    ),
    http.get(path(messageByMessageId), ({ request }) => {
      const found = tasksFx.mailLookup(new URL(request.url).searchParams.get('messageId') ?? '');
      return found ? echo(found) : missing();
    }),
  ];
}

/**
 * Calendar writes and searches, enough for the agenda to be driven by hand against the fixtures. Creating is
 * `aiHandlers`', which keeps the bodies for the assistant's tests: a second handler here would answer first.
 * Contact suggestions are the fixture contacts' handler below, shared with the mail search.
 */
function calendarWriteHandlers() {
  const path = (id: RouteId) => `*${contractRoute(id).path}`;
  return [
    http.patch(path('calendar.updateEvent'), () => HttpResponse.json({ ok: true })),
    http.delete(path('calendar.deleteEvent'), ({ params }) => {
      forgetCreated(String(params.eventId));
      return HttpResponse.json({ ok: true });
    }),
    http.post(path('calendar.replyEvent'), () => HttpResponse.json({ ok: true })),
    http.get(path('calendar.searchEvents'), ({ request }) => {
      const q = (new URL(request.url).searchParams.get('q') ?? '').toLowerCase();
      const events = fx
        .mockupWeekEvents()
        .filter((e) => e.summary.toLowerCase().includes(q))
        .map((e) => ({ ...e, upcoming: true }));
      return HttpResponse.json({ events, truncated: false });
    }),
  ];
}

type Local = (typeof bookRoutes)[keyof typeof bookRoutes];

/** Mocks a route that is not in the contract yet (see `screens/contacts/routes.ts`), same shape as `mock`. */
export function mockLocal(r: Local, resolve: Resolver, status = 200) {
  const method = r.method.toLowerCase() as 'get' | 'put' | 'post' | 'delete';
  return http[method](`*${r.path}`, ({ params }) =>
    HttpResponse.json(resolve({ params }) as never, { status }),
  );
}

const gone = () => HttpResponse.json({ error: 'Not found' }, { status: 404 });
const changed = () => HttpResponse.json({ error: 'changed', code: 'conflict' }, { status: 409 });

/** The write side of the address books: it keeps the cards, so a reload shows what was saved. */
function contactWrites() {
  return [
    http.post(`*${bookRoutes.createContact.path}`, async ({ request, params }) => {
      const body = (await request.json()) as object;
      const book = String(params.id);
      return createOnceFor(request, 'card', { book, ...body }, () => {
        const card = cx.createContact(book, body as never);
        return { id: card.id, answer: card };
      });
    }),
    http.put(`*${bookRoutes.updateContact.path}`, async ({ request, params }) => {
      const { etag, ...write } = (await request.json()) as { etag: string | null };
      const done = cx.updateContact(String(params.id), etag, write as never);
      return done === undefined
        ? gone()
        : done === 'conflict'
          ? changed()
          : HttpResponse.json(cx.detailOf(String(params.id)) as never);
    }),
    http.delete(`*${bookRoutes.deleteContact.path}`, ({ request, params }) => {
      const etag = new URL(request.url).searchParams.get('etag');
      if (etag === null) return HttpResponse.json({ error: 'etag is required' }, { status: 400 });
      const done = cx.deleteContact(String(params.id), etag);
      if (done === 'ok') forgetCreated(String(params.id));
      return done === undefined ? gone() : done === 'conflict' ? changed() : HttpResponse.json({ ok: true });
    }),
    http.get(
      `*${bookRoutes.exportContacts.path}`,
      () => new HttpResponse(cx.exportVcf(), { headers: { 'Content-Type': 'text/vcard; charset=utf-8' } }),
    ),
    http.post(`*${bookRoutes.importContacts.path}`, async ({ request, params }) => {
      const { vcf } = (await request.json()) as { vcf: string };
      const done = cx.importVcf(String(params.id), vcf);
      return done ? HttpResponse.json(done) : HttpResponse.json({ error: 'not a vCard' }, { status: 400 });
    }),
  ];
}

/** The preferences the mock server holds: a PATCH changes them, so a reload shows what was saved. */
let preferences: Record<string, unknown> = { ...fx.preferences, ...mockTheme() };
/** The bodies of the PATCH requests it received, oldest first. */
export const preferencePatches: Record<string, unknown>[] = [];
/** `localStorage['plimail.mock.theme']` = `light` starts the mock account on the light theme (screenshots, QA). */
function mockTheme(): Record<string, unknown> {
  try {
    return globalThis.localStorage?.getItem('plimail.mock.theme') === 'light'
      ? { theme: 'selfhostr-light' }
      : {};
  } catch {
    return {};
  }
}
export function resetPreferences() {
  preferences = { ...fx.preferences, ...mockTheme() };
  preferencePatches.length = 0;
}

/** `localStorage['plimail.mock.dead']` = `1`: the session was ended elsewhere, for every tab at once (browser tests). */
const deadSession = http.all('*/api/*', ({ request }) => {
  const { pathname } = new URL(request.url);
  if (pathname.startsWith('/api/auth/') && pathname !== '/api/auth/me') return undefined;
  return globalThis.localStorage?.getItem('plimail.mock.dead') === '1'
    ? HttpResponse.json({ error: 'Not authenticated' }, { status: 401 })
    : undefined;
});

export const handlers = [
  deadSession,
  ...inlineImageHandlers,
  signatureSwitch,
  ...pgpRawHandlers,
  ...syncHandlers,
  ...calendarWriteHandlers(),
  ...calendarMoreHandlers,
  ...tasksHandlers(),
  live.addEventListener('connection', ({ client }) => {
    if ((globalThis as { __mockWsDown?: boolean }).__mockWsDown) client.close(3000, 'down');
    else {
      client.send(JSON.stringify({ type: 'connected' }));
      // The hub answers a ping with a pong: without it the page takes the socket for dead and reconnects.
      client.addEventListener('message', (e) => {
        if (String(e.data).includes('"ping"')) client.send(JSON.stringify({ type: 'pong' }));
      });
    }
  }),
  syncSocket(live),
  mock('system.version', () => ({ version: '0.1.0', sha: '9a3f1c7d2e4b5a60' })),
  http.post(`*${contractRoute('diagnostics.report').path}`, async ({ request }) => {
    const { salt } = (await request.json()) as { salt: string };
    const accounts = await Promise.all(
      fx.accounts.map(async (a) => ({
        ref: (await accountRef(salt, a.id)) ?? '',
        provider: 'imap' as const,
        authType: 'password' as const,
        enabled: true,
        state: 'idle' as const,
        mode: 'idle' as const,
        connected: true,
        idling: true,
        problem: false,
        syncErrorCode: null,
        recentErrors: {},
        lastSyncAgeSeconds: 42,
        folders: 6,
        messages: 1200,
        pendingFlagPushes: 0,
      })),
    );
    return HttpResponse.json({
      generatedAt: new Date().toISOString(),
      salt,
      server: { version: '0.1.0', sha: '9a3f1c7d2e4b', node: 'v22.20.0', uptimeSeconds: 86_400 },
      database: { ok: true, latencyMs: 2, migrations: { count: 33, latest: '0064_example' } },
      totals: { accounts: accounts.length, folders: 36, messages: 7200, pendingFlagPushes: 0 },
      accounts,
    });
  }),
  ...authHandlers(),
  ...qrHandlers(),
  mock('auth.getPreferences', () => preferences),
  http.patch(`*${contractRoute('auth.patchPreferences').path}`, async ({ request }) => {
    const patch = (await request.json()) as Record<string, unknown>;
    preferencePatches.push(patch);
    preferences = applyPreferencesPatch(preferences, patch);
    return HttpResponse.json({ ok: true });
  }),
  // The trusted-sender lists live in the preferences, as `imageWhitelist: { addresses, domains }`.
  http.post(`*${contractRoute('auth.whitelistAdd').path}`, async ({ request }) => {
    const { type, value } = (await request.json()) as { type: 'address' | 'domain'; value: string };
    const key = type === 'address' ? 'addresses' : 'domains';
    const list = (preferences.imageWhitelist ?? {}) as { addresses?: string[]; domains?: string[] };
    const next = [...new Set([...(list[key] ?? []), value.trim().toLowerCase()])];
    preferences = { ...preferences, imageWhitelist: { ...list, [key]: next } };
    return HttpResponse.json({ ok: true });
  }),
  ...onboardingHandlers,
  ...notifyRulesHandlers,
  mock('accounts.list', () => withNotificationFolders(listAccounts())),
  mock('mail.unreadCounts', () => ({ ...fx.unreadCounts, snoozed: mail.snoozedCount() })),
  mock('calendar.listCalendars', () => fx.calendars),
  ...composeHandlers,
  mock(
    'calendar.updateCalendar',
    ({ params }) => fx.calendars.find((c) => c.id === params.id) ?? fx.calendars[0],
  ),
  http.get(`*${contractRoute('calendar.listEvents').path}`, ({ request }) => {
    const q = new URL(request.url).searchParams;
    const from = new Date(q.get('from') ?? '');
    const to = new Date(q.get('to') ?? '');
    const zone = q.get('tz') ?? 'UTC';
    const hour = new Intl.DateTimeFormat('en-US', { timeZone: zone, hour: 'numeric', hourCycle: 'h23' })
      .formatToParts(from)
      .find((p) => p.type === 'hour')?.value;
    // The agenda asks for whole weeks from midnight, the sidebar for the next days from the current hour.
    if (Number(hour) !== 0) return HttpResponse.json({ events: fx.upcomingEvents(new Date()) });
    const events = [...fx.mockupWeekEvents(), ...fx.mockupDecemberEvents()].filter(
      (e) => new Date(e.start) < to && new Date(e.end) > from,
    );
    return HttpResponse.json({ events });
  }),
  http.get(`*${contractRoute('calendar.searchEvents').path}`, ({ request }) => {
    const q = (new URL(request.url).searchParams.get('q') ?? '').trim().toLowerCase();
    const events = fx
      .mockupWeekEvents()
      .filter((e) => `${e.summary} ${e.location ?? ''}`.toLowerCase().includes(q))
      .map((e) => ({ ...e, upcoming: true }));
    return HttpResponse.json({ events, truncated: false });
  }),
  http.get(`*${contractRoute('search.contacts').path}`, ({ request }) => {
    const q = (new URL(request.url).searchParams.get('q') ?? '').trim().toLowerCase();
    const found = cx.contacts
      .filter((c) => `${c.formattedName} ${c.emails[0]?.value ?? ''}`.toLowerCase().includes(q))
      .slice(0, 10)
      .map((c) => ({ email: c.emails[0]?.value ?? '', name: c.formattedName }));
    return HttpResponse.json({ contacts: q.length >= 2 ? found : [] });
  }),
  ...contactGroupHandlers,
  mockLocal(bookRoutes.list, () => cx.books),
  mockLocal(bookRoutes.listContacts, () => ({ contacts: cx.contacts, truncated: false })),
  http.get(`*${bookRoutes.getContact.path}`, ({ params }) =>
    cx.has(String(params.id)) ? HttpResponse.json(cx.detailOf(String(params.id)) as never) : gone(),
  ),
  ...contactWrites(),
  ...mailHandlers,
  ...labelHandlers,
  ...aiChatHandlers,
  ...aiHandlers,
  ...adminHandlers,
  ...personHandlers,
  ...chatHandlers,
  ...chatTranscriptionHandlers,
  ...chatRoomsHandlers,
  ...chatDecorationsHandlers,
  ...chatBotsHandlers,
  mock('system.health', () => ({ status: 'degraded', accounts: [] })),
  // Last: the routes only the settings call. A settings test puts its own section's handlers first.
  ...settingsHandlers,
];
