// CalDAV and CardDAV discovery of a mail account: specs/api/dav-discovery.md. New (the old backend had none).
import { z } from 'zod';
import { ErrorBody } from '../common.ts';
import { defineRoutes } from '../route.ts';

const SPEC = 'specs/api/dav-discovery.md';

/** One server found: `serverUrl` is what `calendar.addAccountFromMail` / `addressBooks.addAccount` take. */
export const DavFound = z.object({
  serverUrl: z.string(),
  source: z.enum(['well-known', 'srv', 'provider', 'path']),
  /** The known provider matched (`icloud`, `fastmail`, ...), or null. */
  provider: z.string().nullable(),
});

/**
 * An SRV target the address's domain names outside its own hosts: never contacted with the password. The web
 * shows `host` and creates it only when the user ticks it (RFC 6764 section 8).
 */
export const DavSuggestion = z.object({
  kind: z.enum(['caldav', 'carddav']),
  serverUrl: z.string(),
  host: z.string(),
});

export const DavDiscoveryResult = z.object({
  caldav: DavFound.nullable(),
  carddav: DavFound.nullable(),
  /** Only for a kind not found. */
  suggestions: z.array(DavSuggestion),
  /** A server of the account answered that these credentials are refused. */
  authFailed: z.boolean(),
});

/** A saved mail account of the user: its stored password is used, and never leaves the server otherwise. */
export const DavDiscoverBody = z.object({ accountId: z.string().max(100) });

export const davDiscoveryRoutes = defineRoutes([
  {
    id: 'dav.discover',
    method: 'POST',
    path: '/api/dav-discovery',
    auth: 'session',
    body: DavDiscoverBody,
    responses: { 200: DavDiscoveryResult, 400: ErrorBody, 401: ErrorBody, 404: ErrorBody, 429: ErrorBody },
    spec: `${SPEC}#davdiscover`,
  },
]);
