// A stateful CalDAV server for tests: discovery, one calendar home, events with etags that move on every
// write, and the preconditions (If-Match, If-None-Match, Overwrite: F) the routes rely on.
import { multistatus, response, xml } from '@plimail/calendar/testing/fakeDav';
import type { SeenRequest } from './fakes.ts';

export type FakeCaldavOptions = {
  origin?: string;
  home?: string;
  /** Advertises `calendar-auto-schedule` and these calendar user addresses. */
  schedules?: string[];
  /** Refuses MOVE with this status (a server that will not move between calendars). */
  refuseMove?: number;
  /** Refuses MKCALENDAR and the DELETE of a calendar with this status. */
  refuseCollections?: number;
};

export function fakeCaldav(opts: FakeCaldavOptions = {}) {
  const origin = opts.origin ?? 'https://dav.example.org';
  const home = opts.home ?? '/cal/ann/';
  const calendars = new Map<string, { name: string; ctag: string }>();
  const events = new Map<string, { etag: string; ical: string }>();
  let version = 0;
  const nextEtag = () => `"v${++version}"`;
  /** Rewrites an object before storing it, as servers do (return the new text). */
  const hooks: { onPut?: (ical: string) => string } = {};

  const calendarOf = (path: string) => [...calendars.keys()].find((p) => path.startsWith(p));

  const handler = (req: SeenRequest): Response => {
    const url = new URL(req.url);
    const path = url.pathname;
    if (req.method === 'OPTIONS') {
      return new Response('', {
        status: 200,
        headers: { dav: `1, calendar-access${opts.schedules ? ', calendar-auto-schedule' : ''}` },
      });
    }
    if (req.method === 'PROPFIND' && req.body.includes('current-user-principal')) {
      return xml(
        multistatus(
          response(path, `<d:current-user-principal><d:href>${home}</d:href></d:current-user-principal>`),
        ),
      );
    }
    if (req.method === 'PROPFIND' && req.body.includes('calendar-user-address-set')) {
      const hrefs = (opts.schedules ?? []).map((a) => `<d:href>mailto:${a}</d:href>`).join('');
      return xml(
        multistatus(
          response(path, `<cal:calendar-user-address-set>${hrefs}</cal:calendar-user-address-set>`),
        ),
      );
    }
    if (req.method === 'PROPFIND' && req.body.includes('calendar-home-set')) {
      return xml(
        multistatus(
          response(path, `<cal:calendar-home-set><d:href>${home}</d:href></cal:calendar-home-set>`),
        ),
      );
    }
    if (req.method === 'PROPFIND' && path === home) {
      return xml(
        multistatus(
          ...[...calendars].map(([p, c]) =>
            response(
              p,
              `<d:resourcetype><d:collection/><cal:calendar/></d:resourcetype><d:displayname>${c.name}</d:displayname><cs:getctag>${c.ctag}</cs:getctag>`,
            ),
          ),
        ),
      );
    }
    if (req.method === 'PROPFIND') return xml(multistatus(response(path, '<d:resourcetype/>')));
    if (req.method === 'MKCALENDAR') {
      if (opts.refuseCollections) return new Response('', { status: opts.refuseCollections });
      if (!path.startsWith(home) || calendars.has(path)) return new Response('', { status: 405 });
      const name = /<D:displayname>([^<]*)<\/D:displayname>/.exec(req.body)?.[1] ?? '';
      calendars.set(path, { name, ctag: 'c0' });
      return new Response('', { status: 201 });
    }
    if (req.method === 'DELETE' && calendars.has(path)) {
      if (opts.refuseCollections) return new Response('', { status: opts.refuseCollections });
      calendars.delete(path);
      for (const p of [...events.keys()]) if (p.startsWith(path)) events.delete(p);
      return new Response(null, { status: 204 });
    }
    const cal = calendarOf(path);
    if (req.method === 'REPORT' && cal && req.body.includes('calendar-query')) {
      return xml(
        multistatus(
          ...[...events]
            .filter(([p]) => calendarOf(p) === cal)
            .map(([p, e]) => response(p, `<d:getetag>${e.etag}</d:getetag>`)),
        ),
      );
    }
    if (req.method === 'REPORT' && cal && req.body.includes('calendar-multiget')) {
      const hrefs = [...req.body.matchAll(/<href>([^<]+)<\/href>/g)].map((m) => m[1] ?? '');
      return xml(
        multistatus(
          ...hrefs.map((href) => {
            const e = events.get(href);
            return e
              ? response(
                  href,
                  `<d:getetag>${e.etag}</d:getetag><cal:calendar-data>${e.ical}</cal:calendar-data>`,
                )
              : response(href, '', 'HTTP/1.1 404 Not Found');
          }),
        ),
      );
    }
    const e = events.get(path);
    if (req.method === 'GET') {
      return e
        ? new Response(e.ical, { status: 200, headers: { etag: e.etag, 'content-type': 'text/calendar' } })
        : new Response('', { status: 404 });
    }
    if (req.method === 'PUT') {
      const h = Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k.toLowerCase(), v]));
      if (h['if-none-match'] === '*' && e) return new Response('', { status: 412 });
      if (h['if-match'] && (!e || e.etag !== h['if-match'])) return new Response('', { status: 412 });
      const etag = nextEtag();
      events.set(path, { etag, ical: hooks.onPut ? hooks.onPut(req.body) : req.body });
      return new Response(e ? null : '', { status: e ? 204 : 201, headers: { etag } });
    }
    if (req.method === 'DELETE') {
      const match = Object.entries(req.headers).find(([k]) => k.toLowerCase() === 'if-match')?.[1];
      if (!e) return new Response('', { status: 404 });
      if (match && match !== e.etag) return new Response('', { status: 412 });
      events.delete(path);
      return new Response(null, { status: 204 });
    }
    if (req.method === 'MOVE') {
      if (opts.refuseMove) return new Response('', { status: opts.refuseMove });
      const dest = new URL(
        Object.entries(req.headers).find(([k]) => k.toLowerCase() === 'destination')?.[1] ?? '',
      );
      if (!e) return new Response('', { status: 404 });
      if (events.has(dest.pathname)) return new Response('', { status: 412 });
      events.delete(path);
      events.set(dest.pathname, { etag: nextEtag(), ical: e.ical });
      return new Response('', { status: 201 });
    }
    return new Response('', { status: 404 });
  };

  return {
    origin,
    home,
    calendars,
    events,
    hooks,
    handler,
    /** Adds a calendar and returns its URL. */
    addCalendar(name: string, ctag = 'c1'): string {
      const p = `${home}${name.toLowerCase().replace(/\W+/g, '-')}/`;
      calendars.set(p, { name, ctag });
      return `${origin}${p}`;
    },
    /** Puts an object straight into the server and returns its href. */
    seed(calendarUrl: string, name: string, ical: string): string {
      const p = `${new URL(calendarUrl).pathname}${name}`;
      events.set(p, { etag: nextEtag(), ical });
      return `${origin}${p}`;
    },
  };
}

export type FakeCaldav = ReturnType<typeof fakeCaldav>;
