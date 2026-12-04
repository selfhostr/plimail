// /api/dav-discovery: the CalDAV and CardDAV servers of a mail account, found with its own credentials
// (specs/api/dav-discovery.md). Contract: packages/contract/src/api/dav-discovery.ts. The probe and its
// password rules are in davDiscovery/discover.ts; nothing is created here.
import { davDiscoveryRoutes } from '@plimail/contract';
import { decrypt } from '@plimail/core';
import { findOwnedMailAccount, UUID_RE } from '../calendar/store.ts';
import type { DavDiscoveryInput } from '../davDiscovery/discover.ts';
import { davDiscoveryOf } from '../davDiscovery/services.ts';
import type { Api, RouteModule } from '../route.ts';
import { byId, type Ctx } from './helpers.ts';

const R = byId(davDiscoveryRoutes);

/** Discoveries a user may start per minute (each one is up to some 30 requests to other servers). */
export const DISCOVERIES_PER_MINUTE = 6;

const bad = (c: Ctx, error: string) => c.json({ error }, 400);
const notFound = (c: Ctx) => c.json({ error: 'Not found' }, 404);

export const registerDavDiscoveryRoutes: RouteModule = (api: Api) => {
  const { deps } = api;

  api.route(
    R['dav.discover'],
    async (c, { body }) => {
      const userId = c.get('userId');
      const { accountId } = body;
      if (!UUID_RE.test(accountId)) return notFound(c);
      // Counted before any database read or decryption.
      const rate = deps.mailAccounts.rateLimiter.consume(
        `dav-discovery:${userId}`,
        DISCOVERIES_PER_MINUTE,
        60_000,
      );
      if (rate.limited) {
        c.header('Retry-After', String(Math.ceil(rate.resetMs / 1000)));
        return c.json({ error: 'Too many discoveries, try again in a minute' }, 429);
      }
      const mail = await findOwnedMailAccount(deps.db, userId, accountId);
      if (!mail) return notFound(c);
      const password =
        mail.oauth_provider || !mail.auth_pass
          ? null
          : decrypt(mail.auth_pass, deps.calendar.encryptionKey, deps.log);
      if (!password) return bad(c, 'This mail account has no password to connect with');
      const input: DavDiscoveryInput = {
        email: mail.email_address,
        imapHost: mail.imap_host,
        smtpHost: mail.smtp_host,
        username: mail.auth_user || mail.email_address,
        password,
      };
      const discovery = davDiscoveryOf(deps);
      const result = await discovery.discover(input, c.req.raw.signal);
      discovery.found.remember(userId, accountId, result);
      // Counts only: never the address, the hosts tried or anything about the credentials.
      deps.log.info(
        {
          caldav: result.caldav?.source ?? null,
          carddav: result.carddav?.source ?? null,
          suggestions: result.suggestions.length,
          authFailed: result.authFailed,
        },
        'dav discovery done',
      );
      const pub = (f: typeof result.caldav) =>
        f ? { serverUrl: f.serverUrl, source: f.source, provider: f.provider } : null;
      return c.json(
        {
          caldav: pub(result.caldav),
          carddav: pub(result.carddav),
          suggestions: result.suggestions,
          authFailed: result.authFailed,
        },
        200,
      );
    },
    { onInvalid: (c) => bad(c, 'A mail account is required') },
  );
};
