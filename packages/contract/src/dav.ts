// The CardDAV server under `/carddav` and the `/.well-known/carddav` redirect.
// These routes speak WebDAV (extra HTTP methods, XML and vCard bodies, Basic auth), so they do not fit
// `RouteContract`, whose methods are the REST verbs and whose bodies are JSON. Behaviour:
// specs/api/contacts.md, sections `carddav.*`.
import { z } from 'zod';

export type DavMethod = 'OPTIONS' | 'PROPFIND' | 'REPORT' | 'GET' | 'PUT' | 'DELETE';

export type DavRouteContract = {
  /** Stable id, `dav.<name>`. */
  id: string;
  method: DavMethod;
  /** Express-style path, e.g. `/carddav/:userId/:bookId/:uid.vcf`. */
  path: string;
  /** `basic`: HTTP Basic against the users table. `none`: reachable without credentials. */
  auth: 'none' | 'basic';
  /** Request headers the route reads, keyed by lowercase name (`depth`, `if-match`). */
  headers?: z.ZodType;
  /** Request body, as the raw text of an XML or vCard document. */
  body?: z.ZodType;
  /** One schema per documented status code, for the body as text (empty string when there is none). */
  responses: Partial<Record<number, z.ZodType>>;
  /** Headers the response carries, per status code, keyed by lowercase name. */
  responseHeaders?: Partial<Record<number, z.ZodType>>;
  /** Where the behaviour is described, e.g. `specs/api/contacts.md#carddavgetcard`. */
  spec: string;
};

export function defineDavRoutes<const T extends readonly DavRouteContract[]>(routes: T): T {
  return routes;
}

const SPEC = 'specs/api/contacts.md';

/** A vCard document: at least one `BEGIN:VCARD` ... `END:VCARD` pair. Stored verbatim by the server. */
export const VCardText = z
  .string()
  .refine((s) => /^BEGIN:VCARD\b/im.test(s) && /^END:VCARD\b/im.test(s), 'not a vCard document');

/** An XML document the server reads (PROPFIND or REPORT body). Only non-empty text is required. */
export const DavXmlRequest = z.string();

/** A `207 Multi-Status` body: an XML document whose root is `multistatus`, in any namespace prefix. */
export const DavMultistatus = z
  .string()
  .refine((s) => /<([A-Za-z][\w-]*:)?multistatus[\s>]/.test(s), 'not a multistatus');

/** A body that is plain text or empty: redirects, 204, and the 4xx reasons. */
export const DavText = z.string();

/** The `Depth` request header. Absent means `0`; the server only distinguishes `1`. */
export const DavDepth = z.enum(['0', '1', 'infinity']);

export const DavDepthHeaders = z.object({ depth: DavDepth.optional() });

/**
 * Conditional headers on PUT and DELETE (RFC 9110 section 13): `If-Match` is `*` or quoted etags and fails
 * (412) on a missing card; `If-None-Match: *` on PUT only creates.
 */
export const DavIfMatchHeaders = z.object({
  'if-match': z.string().optional(),
  'if-none-match': z.string().optional(),
});

/** A quoted entity tag as the server sends it (`"<md5>"`). */
export const DavEtag = z.string().regex(/^"[^"]+"$/);

export const DavEtagHeaders = z.object({ etag: DavEtag });

export const DavAuthChallengeHeaders = z.object({
  'www-authenticate': z.literal('Basic realm="Plimail CardDAV"'),
});

export const DavRetryAfterHeaders = z.object({ 'retry-after': z.string() });

/** Answers every DAV route can give before it does anything, from `carddav.auth`. */
const authFailures = {
  401: DavText,
  403: DavText,
  429: DavText,
} as const;
const authFailureHeaders = {
  401: DavAuthChallengeHeaders,
  429: DavRetryAfterHeaders,
} as const;

export const davRoutes = defineDavRoutes([
  {
    id: 'dav.wellKnownGet',
    method: 'GET',
    path: '/.well-known/carddav',
    auth: 'none',
    responses: { 308: DavText },
    responseHeaders: { 308: z.object({ location: z.literal('/carddav/') }) },
    spec: `${SPEC}#carddavdiscovery`,
  },
  {
    id: 'dav.wellKnownPropfind',
    method: 'PROPFIND',
    path: '/.well-known/carddav',
    auth: 'none',
    responses: { 308: DavText },
    responseHeaders: { 308: z.object({ location: z.literal('/carddav/') }) },
    spec: `${SPEC}#carddavdiscovery`,
  },
  {
    id: 'dav.options',
    method: 'OPTIONS',
    path: '/carddav/*',
    auth: 'basic',
    responses: { 200: DavText, ...authFailures },
    responseHeaders: {
      200: z.object({
        allow: z.literal('OPTIONS, GET, PUT, DELETE, PROPFIND, REPORT'),
        dav: z.literal('1, 2, 3, addressbook'),
      }),
      ...authFailureHeaders,
    },
    spec: `${SPEC}#carddavdiscovery`,
  },
  {
    id: 'dav.propfindRoot',
    method: 'PROPFIND',
    path: '/carddav/',
    auth: 'basic',
    headers: DavDepthHeaders,
    body: DavXmlRequest.optional(),
    responses: { 207: DavMultistatus, ...authFailures },
    responseHeaders: authFailureHeaders,
    spec: `${SPEC}#carddavdiscovery`,
  },
  {
    id: 'dav.propfindPrincipal',
    method: 'PROPFIND',
    path: '/carddav/:userId/',
    auth: 'basic',
    headers: DavDepthHeaders,
    body: DavXmlRequest.optional(),
    responses: { 207: DavMultistatus, ...authFailures },
    responseHeaders: authFailureHeaders,
    spec: `${SPEC}#carddavdiscovery`,
  },
  {
    id: 'dav.propfindBook',
    method: 'PROPFIND',
    path: '/carddav/:userId/:bookId/',
    auth: 'basic',
    headers: DavDepthHeaders,
    body: DavXmlRequest.optional(),
    responses: { 207: DavMultistatus, 404: DavText, ...authFailures },
    responseHeaders: authFailureHeaders,
    spec: `${SPEC}#carddavdiscovery`,
  },
  {
    id: 'dav.report',
    method: 'REPORT',
    path: '/carddav/:userId/:bookId/',
    auth: 'basic',
    body: DavXmlRequest,
    responses: { 207: DavMultistatus, 404: DavText, 413: DavText, ...authFailures },
    responseHeaders: authFailureHeaders,
    spec: `${SPEC}#carddavreport`,
  },
  {
    id: 'dav.getCard',
    method: 'GET',
    path: '/carddav/:userId/:bookId/:uid.vcf',
    auth: 'basic',
    responses: { 200: VCardText, 404: DavText, ...authFailures },
    responseHeaders: { 200: DavEtagHeaders, ...authFailureHeaders },
    spec: `${SPEC}#carddavgetcard`,
  },
  {
    id: 'dav.putCard',
    method: 'PUT',
    path: '/carddav/:userId/:bookId/:uid.vcf',
    auth: 'basic',
    headers: DavIfMatchHeaders,
    body: VCardText,
    responses: {
      201: DavText,
      204: DavText,
      400: DavText,
      404: DavText,
      409: DavText,
      412: DavText,
      413: DavText,
      500: DavText,
      ...authFailures,
    },
    responseHeaders: { 201: DavEtagHeaders, 204: DavEtagHeaders, ...authFailureHeaders },
    spec: `${SPEC}#carddavputcard`,
  },
  {
    id: 'dav.deleteCard',
    method: 'DELETE',
    path: '/carddav/:userId/:bookId/:uid.vcf',
    auth: 'basic',
    headers: DavIfMatchHeaders,
    responses: { 204: DavText, 404: DavText, 412: DavText, 500: DavText, ...authFailures },
    responseHeaders: authFailureHeaders,
    spec: `${SPEC}#carddavdeletecard`,
  },
]);
