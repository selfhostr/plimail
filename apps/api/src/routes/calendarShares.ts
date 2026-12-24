// Calendar sharing (specs/api/calendar.md#sharing): shares by address, the read-only ICS link, and the
// calendars other people shared with the user. Stored in Postgres (calendar/shares.ts).
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { calendarRoutes } from '@plimail/contract';
import type { Context } from 'hono';
import { sql } from 'kysely';
import { PROOF_VALID_MS } from '../accounts/addressVerification.ts';
import { logAuthEvent } from '../auth/events.ts';
import { clientIp } from '../auth/http.ts';
import { rateLimitAddress } from '../auth/limits.ts';
import { syncAndTell } from '../calendar/shareHolders.ts';
import {
  EMAIL_RE,
  giveToNewHolder,
  insertShare,
  isOwnAddress,
  mergeIcs,
  ownedCalendar,
  publicLinkToken,
  publicShared,
  publicTokenHash,
  sealedToken,
  sharedWithUser,
  shareForUser,
  sharesOf,
  sharing,
  strangersTo,
  viewShares,
} from '../calendar/shares.ts';
import { UUID_RE } from '../calendar/store.ts';
import type { AppEnv } from '../env.ts';
import type { Api, RouteModule } from '../route.ts';

const R = Object.fromEntries(calendarRoutes.map((r) => [r.id, r])) as {
  [K in (typeof calendarRoutes)[number] as K['id']]: K;
};

const notFound = (c: Context<AppEnv>) => c.json({ error: 'Not found' }, 404);
const WRITE_UNAVAILABLE = {
  error: 'Sharing with write access is not available: a shared calendar is read-only',
  code: 'write_unavailable',
} as const;
const MIN_TARGET_QUERY = 2;
const FULL_ADDRESS = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_TARGETS = 8;
/** Public feed fetches per minute, per link and per client address (calendar apps poll every few minutes). */
const FEED_PER_TOKEN_PER_MINUTE = 30;
const FEED_PER_ADDRESS_PER_MINUTE = 60;
/** Part of the feed's ETag: bump it when mergeIcs changes what it writes for the same rows. */
const FEED_FORMAT = 'ics-feed-2';
/** `calendar.shareTargets` lookups and new shares per minute and user: both name the instance's accounts. */
const TARGETS_PER_MINUTE = 30;
type LinkRow = { token: string | null; token_enc: string | null; created_at: Date };
const sameHash = (a: string, b: string) =>
  a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const sha256 = (text: string) => createHash('sha256').update(text).digest('base64url');

/** True when `If-None-Match` names `etag` (or is `*`); weak and strong forms compare alike. */
export function etagMatches(header: string | undefined, etag: string): boolean {
  if (!header) return false;
  const bare = (t: string) => t.trim().replace(/^W\//, '');
  return header.split(',').some((t) => t.trim() === '*' || bare(t) === bare(etag));
}

export const registerCalendarShareRoutes: RouteModule = (api: Api) => {
  const { deps } = api;
  const { db } = deps;

  const publicUrl = (c: Context<AppEnv>, token: string) => {
    const origin = deps.config.appUrl ?? new URL(c.req.url).origin;
    return `${origin.replace(/\/+$/, '')}/api/calendar/public/${token}.ics`;
  };
  const linkView = (c: Context<AppEnv>, l: LinkRow | undefined) => {
    const token = l ? publicLinkToken(l, deps.config.encryptionKey) : null;
    return l && token ? { url: publicUrl(c, token), createdAt: new Date(l.created_at).toISOString() } : null;
  };
  const linkOf = (calendarId: string) =>
    sharing(db)
      .selectFrom('calendar_public_links')
      .select(['token', 'token_enc', 'created_at'])
      .where('calendar_id', '=', calendarId)
      .executeTakeFirst();

  api.route(R['calendar.listShares'], async (c, { params }) => {
    const cal = UUID_RE.test(params.id) ? await ownedCalendar(db, c.get('userId'), params.id) : null;
    if (!cal) return notFound(c);
    return c.json(
      { shares: await sharesOf(db, c.get('userId'), cal.id), publicLink: linkView(c, await linkOf(cal.id)) },
      200,
    );
  });

  api.route(R['calendar.addShare'], async (c, { params, body }) => {
    const userId = c.get('userId');
    const cal = UUID_RE.test(params.id) ? await ownedCalendar(db, userId, params.id) : null;
    if (!cal) return notFound(c);
    const email = body.email.trim().toLowerCase();
    if (email.length > 254 || !EMAIL_RE.test(email)) {
      return c.json({ error: 'Invalid email address', code: 'invalid_email' }, 400);
    }
    if (body.permission !== 'read') return c.json(WRITE_UNAVAILABLE, 400);
    if (await isOwnAddress(db, userId, email)) {
      return c.json({ error: 'This calendar is already yours', code: 'own_address' }, 400);
    }
    // The answer names the account behind an address, as a lookup does: one limit for both.
    const tooMany = limited(c, `share-targets:${userId}`, TARGETS_PER_MINUTE);
    if (tooMany) return tooMany;
    const row = await insertShare(db, userId, { calendarId: cal.id, email, permission: body.permission });
    if (!row) return c.json({ error: 'Already shared with this address', code: 'already_shared' }, 409);
    const [view] = await viewShares(db, c.get('userId'), [row]);
    return c.json(view as NonNullable<typeof view>, 200);
  });

  api.route(R['calendar.updateShare'], async (c, { params, body }) => {
    const cal = UUID_RE.test(params.id) ? await ownedCalendar(db, c.get('userId'), params.id) : null;
    if (!cal || !UUID_RE.test(params.shareId)) return notFound(c);
    if (body.permission !== 'read') return c.json(WRITE_UNAVAILABLE, 400);
    const row = await sharing(db)
      .updateTable('calendar_shares')
      .set({ permission: body.permission })
      .where('id', '=', params.shareId)
      .where('calendar_id', '=', cal.id)
      .returning(['id', 'email', 'permission', 'status'])
      .executeTakeFirst();
    if (!row) return notFound(c);
    // The owner's answer when somebody else proved the address since: the share is for them, who accept it or not.
    if (body.toNewHolder && (await giveToNewHolder(db, c.get('userId'), row.id))) row.status = 'pending';
    const [view] = await viewShares(db, c.get('userId'), [row]);
    return c.json(view as NonNullable<typeof view>, 200);
  });

  api.route(R['calendar.removeShare'], async (c, { params }) => {
    const cal = UUID_RE.test(params.id) ? await ownedCalendar(db, c.get('userId'), params.id) : null;
    if (!cal || !UUID_RE.test(params.shareId)) return notFound(c);
    const gone = await sharing(db)
      .deleteFrom('calendar_shares')
      .where('id', '=', params.shareId)
      .where('calendar_id', '=', cal.id)
      .returning('id')
      .executeTakeFirst();
    return gone ? c.json({ ok: true as const }, 200) : notFound(c);
  });

  // ── The public link ──

  api.route(R['calendar.createPublicLink'], async (c, { params }) => {
    const cal = UUID_RE.test(params.id) ? await ownedCalendar(db, c.get('userId'), params.id) : null;
    if (!cal) return notFound(c);
    // 32 random bytes: the token is the whole credential. A second request returns the same link. Stored as a
    // hash (the lookup) and an encrypted copy (shown again in the share dialog), never in clear.
    const fresh = () => sealedToken(randomBytes(32).toString('base64url'), deps.config.encryptionKey);
    const known = await linkOf(cal.id);
    if (known && !publicLinkToken(known, deps.config.encryptionKey)) {
      // Sealed under another key: it cannot be shown, so it is replaced by a new link.
      await sharing(db)
        .updateTable('calendar_public_links')
        .set({ ...fresh(), created_at: new Date() })
        .where('calendar_id', '=', cal.id)
        .execute();
    } else {
      await sharing(db)
        .insertInto('calendar_public_links')
        .values({ calendar_id: cal.id, ...fresh() })
        .onConflict((oc) => oc.column('calendar_id').doNothing())
        .execute();
    }
    if (!known) {
      void logAuthEvent(db, deps.log, 'calendar_link_created', {
        userId: c.get('userId'),
        username: c.get('session').data.username,
        ip: clientIp(c),
        success: true,
      });
    }
    const link = await linkOf(cal.id);
    return c.json(linkView(c, link) as NonNullable<ReturnType<typeof linkView>>, 200);
  });

  api.route(R['calendar.revokePublicLink'], async (c, { params }) => {
    const cal = UUID_RE.test(params.id) ? await ownedCalendar(db, c.get('userId'), params.id) : null;
    if (!cal) return notFound(c);
    await sharing(db).deleteFrom('calendar_public_links').where('calendar_id', '=', cal.id).execute();
    return c.json({ ok: true as const }, 200);
  });

  /** 429 with `Retry-After` once `key` went past `max` hits this minute, else null. */
  const limited = (c: Context<AppEnv>, key: string, max: number) => {
    const rate = deps.auth.limiter.consume(key, max, 60_000);
    if (!rate.limited) return null;
    c.header('Retry-After', String(Math.max(1, Math.ceil(rate.resetMs / 1000))));
    return c.json({ error: 'Too many requests, try again in a minute' }, 429);
  };

  api.route(R['calendar.publicFeed'], async (c, { params }) => {
    // Per address, but only misses count: a hit is handed back once the link is known, so Google or Outlook
    // polling many feeds from a few addresses are never throttled, and guessing tokens stays bounded.
    const ipKey = `ics:ip:${rateLimitAddress(clientIp(c))}`;
    const byAddress = limited(c, ipKey, FEED_PER_ADDRESS_PER_MINUTE);
    if (byAddress) return byAddress;
    const token = params.token.replace(/\.ics$/i, '');
    const link = /^[A-Za-z0-9_-]{20,100}$/.test(token)
      ? await sharing(db)
          .selectFrom('calendar_public_links as l')
          .innerJoin('calendars as c', 'c.id', 'l.calendar_id')
          .select(['l.calendar_id', 'l.token_hash', sql<string>`COALESCE(c.display_name, c.name)`.as('name')])
          .where('l.token_hash', '=', publicTokenHash(token))
          .where('c.ignored', '=', false)
          .executeTakeFirst()
      : undefined;
    // The index finds the row by the hash of the token (unguessable, so the lookup leaks nothing about the
    // token); the comparison itself is constant time.
    if (!link?.token_hash || !sameHash(link.token_hash, publicTokenHash(token))) return notFound(c);
    deps.auth.limiter.release(ipKey);
    // Then per link (the key is a hash, never the token).
    const byToken = limited(c, `ics:token:${sha256(token)}`, FEED_PER_TOKEN_PER_MINUTE);
    if (byToken) return byToken;
    // The ETag comes from the rows' ids and versions and the name, read without the event bodies: a calendar
    // app that sends it back gets a 304 before any event is loaded.
    const version = await sql<{ digest: string | null; n: string }>`
      SELECT count(*) AS n,
             md5(string_agg(id::text || '/' || updated_at::text || '/' || COALESCE(etag, ''), ',' ORDER BY id))
               AS digest
      FROM calendar_events WHERE calendar_id = ${link.calendar_id}`.execute(db);
    const v = version.rows[0];
    const etag = `"${sha256(`${FEED_FORMAT}\n${link.name}\n${v?.n ?? 0}\n${v?.digest ?? ''}`)}"`;
    const headers = {
      ETag: etag,
      // `no-cache`: a client may keep the feed but asks again (with If-None-Match); `private`: no shared cache.
      'Cache-Control': 'private, no-cache',
      'X-Robots-Tag': 'noindex',
      'Referrer-Policy': 'no-referrer',
    };
    if (etagMatches(c.req.header('if-none-match'), etag)) return new Response(null, { status: 304, headers });
    const rows = await db
      .selectFrom('calendar_events')
      .select('ical')
      .where('calendar_id', '=', link.calendar_id)
      .orderBy('id')
      .execute();
    const body = await mergeIcs(
      link.name,
      rows.map((r) => r.ical),
    );
    return new Response(body, {
      status: 200,
      headers: { ...headers, 'Content-Type': 'text/calendar; charset=utf-8' },
    });
  });

  // ── Calendars shared with the user ──

  /** A share whose recipient changed since it was read is not this user's to answer any more. */
  const boundTo = (userId: string) => sql<boolean>`EXISTS (SELECT 1 FROM calendar_share_recipients r
    WHERE r.share_id = calendar_shares.id AND r.user_id = ${userId}::uuid)`;
  const dropShare = (userId: string, id: string) =>
    sharing(db)
      .deleteFrom('calendar_shares')
      .where('id', '=', id)
      .where(boundTo(userId))
      .returning('id')
      .executeTakeFirst();

  api.route(R['calendar.listSharedWithMe'], async (c) => {
    // Shares that wait for a proof this user now holds are bound first; a failure there never fails the list.
    await syncAndTell(deps, c.get('userId')).catch((err: unknown) => {
      deps.log.warn({ err }, 'calendar share bindings not brought up to date');
    });
    const rows = await sharedWithUser(db, c.get('userId'));
    return c.json({ calendars: rows.map(publicShared) }, 200);
  });

  api.route(R['calendar.answerShare'], async (c, { params, body }) => {
    const share = UUID_RE.test(params.id) ? await shareForUser(db, c.get('userId'), params.id) : null;
    if (!share) return notFound(c);
    if (body.accept) {
      const taken = await sharing(db)
        .updateTable('calendar_shares')
        .set({ status: 'active' })
        .where('id', '=', share.id)
        .where(boundTo(c.get('userId')))
        .returning('id')
        .executeTakeFirst();
      if (!taken) return notFound(c);
    } else if (!(await dropShare(c.get('userId'), share.id))) {
      return notFound(c);
    }
    return c.json({ ok: true as const }, 200);
  });

  api.route(R['calendar.leaveShare'], async (c, { params }) => {
    const share = UUID_RE.test(params.id) ? await shareForUser(db, c.get('userId'), params.id) : null;
    if (!share || !(await dropShare(c.get('userId'), share.id))) return notFound(c);
    return c.json({ ok: true as const }, 200);
  });

  api.route(
    R['calendar.shareTargets'],
    async (c, { query }) => {
      const tooMany = limited(c, `share-targets:${c.get('userId')}`, TARGETS_PER_MINUTE);
      if (tooMany) return tooMany;
      const q = query.q.trim().toLowerCase();
      if (q.length < MIN_TARGET_QUERY) return c.json({ error: 'Type at least 2 characters' }, 400);
      // A verified address of this instance, by its whole address only: a fragment or a name would list the
      // instance's people to anyone signed in. An address only typed into an account, or an alias, is never offered.
      if (!FULL_ADDRESS.test(q)) return c.json({ users: [] }, 200);
      const { rows } = await sql<{ id: string; email: string; name: string | null }>`
        SELECT DISTINCT u.id, v.address AS email, u.display_name AS name
        FROM email_accounts e
        JOIN users u ON u.id = e.user_id
        JOIN email_account_verifications v ON v.account_id = e.id AND v.user_id = e.user_id
        WHERE e.user_id <> ${c.get('userId')}
          AND v.verified_at IS NOT NULL AND v.account_email = e.email_address
          AND v.verified_at > now() - ${PROOF_VALID_MS / 1000}::int * interval '1 second'
          AND v.address = ${q}
        ORDER BY 2
        LIMIT ${MAX_TARGETS * 3}`.execute(db);
      const strangers = await strangersTo(
        db,
        c.get('userId'),
        rows.map((r) => r.id),
      );
      const seen = new Set<string>();
      const users = [];
      for (const r of rows) {
        if (strangers.has(r.id) || seen.has(r.email)) continue;
        seen.add(r.email);
        users.push({ name: r.name, email: r.email });
        if (users.length === MAX_TARGETS) break;
      }
      return c.json({ users }, 200);
    },
    { onInvalid: (c) => c.json({ error: 'Type at least 2 characters' }, 400) },
  );
};
