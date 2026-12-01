// The WebDAV XML the CardDAV server writes, as plain strings with the shapes the old server used.
const DAV_NS = 'DAV:';
const CARD_NS = 'urn:ietf:params:xml:ns:carddav';
const CS_NS = 'http://calendarserver.org/ns/';

export function xmlEscape(s: unknown): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const HEADER = '<?xml version="1.0" encoding="UTF-8"?>';

export function multistatus(responses: string[]): string {
  return [
    HEADER,
    `<D:multistatus xmlns:D="${DAV_NS}" xmlns:C="${CARD_NS}" xmlns:CS="${CS_NS}">`,
    ...responses,
    '</D:multistatus>',
  ].join('');
}

/** The answer to a sync-collection REPORT: no `CS` namespace, the token last. */
export function syncMultistatus(responses: string[], token: string): string {
  return [
    HEADER,
    `<D:multistatus xmlns:D="${DAV_NS}" xmlns:C="${CARD_NS}">`,
    ...responses,
    `<D:sync-token>${xmlEscape(token)}</D:sync-token>`,
    '</D:multistatus>',
  ].join('');
}

export function response(href: string, props: string[]): string {
  return [
    '<D:response>',
    `<D:href>${xmlEscape(href)}</D:href>`,
    '<D:propstat><D:prop>',
    ...props,
    '</D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat>',
    '</D:response>',
  ].join('');
}

export const hrefProp = (name: string, href: string): string =>
  `<${name}><D:href>${xmlEscape(href)}</D:href></${name}>`;
