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

/** The inverse of xmlEscape, plus numeric references, for the few values read from a request body. */
export function xmlUnescape(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#[0-9]+|lt|gt|quot|apos|amp);/gi, (_, e: string) => {
    const k = e.toLowerCase();
    if (k === 'lt') return '<';
    if (k === 'gt') return '>';
    if (k === 'quot') return '"';
    if (k === 'apos') return "'";
    if (k === 'amp') return '&';
    const code = k.startsWith('#x') ? Number.parseInt(k.slice(2), 16) : Number.parseInt(k.slice(1), 10);
    return code <= 0x10ffff ? String.fromCodePoint(code) : '';
  });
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

/** A member that does not exist (a multiget href of a deleted card): a bare 404 status, no propstat. */
export function notFoundResponse(href: string): string {
  return `<D:response><D:href>${xmlEscape(href)}</D:href><D:status>HTTP/1.1 404 Not Found</D:status></D:response>`;
}

/** A member left out of an answer that is already too large: a bare 507 status (RFC 4918 section 11.5). */
export function tooLargeResponse(href: string): string {
  return `<D:response><D:href>${xmlEscape(href)}</D:href><D:status>HTTP/1.1 507 Insufficient Storage</D:status></D:response>`;
}

/** The 403 body of a sync-collection whose token is unknown or out of date (RFC 6578 section 3.2). */
export function validSyncTokenError(): string {
  return `${HEADER}<D:error xmlns:D="${DAV_NS}"><D:valid-sync-token/></D:error>`;
}
