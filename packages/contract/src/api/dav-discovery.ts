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

export const DavDiscoveryResult = z.object({
  caldav: DavFound.nullable(),
  carddav: DavFound.nullable(),
  /** A server of the account answered that these credentials are refused. */
  authFailed: z.boolean(),
});

/** Either a saved mail account (its stored password is used), or an address with typed credentials. */
export const DavDiscoverBody = z.object({
  accountId: z.string().max(100).optional(),
  email: z.string().max(254).optional(),
  /** The IMAP host, a hint for the provider table and the well-known lookups. */
  host: z.string().max(253).optional(),
  username: z.string().max(500).optional(),
  password: z.string().max(1000).optional(),
});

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
