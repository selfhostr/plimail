// Test helper: a CaldavTransport answering from a handler, recording each request.

import type { CaldavTransport } from '../caldavClient.ts';

export type SeenRequest = { method: string; url: string; headers: Record<string, string>; body: string };
export type Handler = (req: SeenRequest) => Response | Promise<Response>;

export function fakeTransport(handler: Handler, { blockedHosts = [] as string[] } = {}) {
  const seen: SeenRequest[] = [];
  const transport: CaldavTransport = {
    async fetch(url, init) {
      const req: SeenRequest = {
        method: String(init.method),
        url,
        headers: { ...(init.headers as Record<string, string>) },
        body: typeof init.body === 'string' ? init.body : '',
      };
      seen.push(req);
      return handler(req);
    },
    async validateHost(hostname) {
      return blockedHosts.includes(hostname) ? `Host ${hostname} is not allowed` : null;
    },
  };
  return { transport, seen };
}

export const xml = (body: string, status = 207, headers: Record<string, string> = {}): Response =>
  new Response(`<?xml version="1.0" encoding="utf-8"?>\n${body}`, {
    status,
    headers: { 'content-type': 'application/xml; charset=utf-8', ...headers },
  });

export const multistatus = (...responses: string[]): string =>
  `<d:multistatus xmlns:d="DAV:" xmlns:cal="urn:ietf:params:xml:ns:caldav" xmlns:cs="http://calendarserver.org/ns/" xmlns:x1="http://apple.com/ns/ical/">${responses.join('')}</d:multistatus>`;

export const response = (href: string, props: string, status = 'HTTP/1.1 200 OK'): string =>
  `<d:response><d:href>${href}</d:href><d:propstat><d:prop>${props}</d:prop><d:status>${status}</d:status></d:propstat></d:response>`;
