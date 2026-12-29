// /api/calendar: CalDAV accounts, calendars, events expanded for display, writes to the server, and
// invitations (specs/api/calendar.md). Contracts: packages/contract/src/api/calendar.ts.
import { randomUUID } from 'node:crypto';
import {
  applyEdit,
  buildEvent,
  type EventReminder,
  eventColorIn,
  eventLoopYielder,
  eventReminders,
  eventTimes,
  expandResourceAsync,
  inviteContent,
  inviteInfo,
  kyselySyncStore,
  MAX_REMINDER_MINUTES,
  OccurrenceQuota,
  occurrenceOnly,
  REMINDER_REACH_MS,
  remindersBetween,
  removeOccurrence,
  roleOf,
  StepQuota,
  searchEvents,
  setEventReminders,
  splitSeries,
  truncateSeries,
} from '@plimail/calendar';
import { CALENDAR_COLORS, calendarRoutes } from '@plimail/contract';
import { decrypt, encrypt } from '@plimail/core';
import { isSmtpDisabledError } from '@plimail/smtp';
import type { Context } from 'hono';
import { sql } from 'kysely';
import { davRoute } from '../addressBooks/davSlots.ts';
import { InvitationService } from '../calendar/invitations.ts';
import { ColorUnavailableError, NewEvent } from '../calendar/newEvent.ts';
import { importedGuests } from '../calendar/received.ts';
import { remindersOnSql, setAccountReminders, setCalendarReminders } from '../calendar/reminderMutes.ts';
import { defaultReach, reminderSettings } from '../calendar/reminderSettings.ts';
import { calendarRuntime } from '../calendar/runtime.ts';
import { sharedWithUser } from '../calendar/shares.ts';
import { shownEventRows } from '../calendar/shown.ts';
import {
  type CalendarForWrite,
  findOwnedMailAccount,
  listAccounts,
  listCalendars,
  listMailAccounts,
  loadAccount,
  loadCalendar,
  loadCalendarRow,
  type OwnedMailAccount,
  publicAccount,
  publicCalendar,
  saveAccount,
  UUID_RE,
} from '../calendar/store.ts';
import {
  listSubscriptions,
  publicSubscription,
  refreshSubscription,
  removeSubscription,
  subscriptionDeps,
  updateSubscription,
} from '../calendar/subscriptions.ts';
import {
  attendeeFirst,
  badZone,
  COLOR_RE,
  clampInterval,
  colorUnavailable,
  eventColorsFor,
  eventInput,
  idFirst,
  MAX_WINDOW_MS,
  messages,
  otherAccount,
  RID_RE,
  zoneName,
} from '../calendar/validation.ts';
import { EventWrites, type Failure, mailOptions, readOnly, writeFailure } from '../calendar/writes.ts';
import { createKeyOf, createRefusal, forgetCreated } from '../create/keys.ts';
import { mailPasswordGate } from '../davDiscovery/mailPassword.ts';
import type { AppEnv } from '../env.ts';
import { unreachableAnswer } from '../remoteDavErrors.ts';
import type { Api, RouteModule } from '../route.ts';
import { calendarWritesOff, sendingOff } from './helpers.ts';

/** The widest window of `calendar.dueReminders` (the web asks for about three days). */
const MAX_REMINDER_WINDOW_MS = 31 * 86_400_000;

/** Where `calendar.setReminderDefaults` keeps them: `users.preferences`, `{ [calendarId]: Reminder[] }`. */
const DEFAULTS_KEY = 'calendarReminderDefaults';

const R = Object.fromEntries(calendarRoutes.map((r) => [r.id, r])) as {
  [K in (typeof calendarRoutes)[number] as K['id']]: K;
};

const SEARCHES_PER_MINUTE = 60;
const FALLBACK_NAME_MAX = 100;
/** Tests of a saved account a user may start per minute, calendars and address books together. */
export const DAV_TESTS_PER_MINUTE = 10;

const notFound = (c: Context<AppEnv>) => c.json({ error: 'Not found' }, 404);
const bad = (c: Context<AppEnv>, error: string) => c.json({ error }, 400);
const fail = (c: Context<AppEnv>, f: Failure) => c.json(f.body, f.status);
const beingAnswered = (c: Context<AppEnv>) =>
  c.json({ error: 'This invitation is being answered', code: 'busy' }, 409);

/**
 * Which occurrences of a series a write reaches: one, it and the ones after it, or all (absent). Null for
 * anything else, which is refused rather than read as the whole series: a client that meant fewer
 * occurrences would otherwise delete or rewrite them all.
 */
type Scope = 'this' | 'following' | 'all';
const scopeOf = (raw: string | undefined): Scope | null =>
  raw === undefined || raw === 'all' ? 'all' : raw === 'this' || raw === 'following' ? raw : null;
const unsupportedScope = (c: Context<AppEnv>) =>
  c.json({ error: 'Unknown scope', code: 'scope_unsupported' }, 400);

/** At most `max` hits per user and minute, counted in memory (one API process). */
function searchLimiter(now: () => number = Date.now) {
  const buckets = new Map<string, { count: number; resetAt: number }>();
  return (userId: string): { limited: boolean; retryAfter: number } => {
    const t = now();
    const b = buckets.get(userId);
    if (!b || t >= b.resetAt) {
      buckets.set(userId, { count: 1, resetAt: t + 60_000 });
      return { limited: false, retryAfter: 60 };
    }
    b.count++;
    return {
      limited: b.count > SEARCHES_PER_MINUTE,
      retryAfter: Math.max(1, Math.ceil((b.resetAt - t) / 1000)),
    };
  };
}

export const registerCalendarRoutes: RouteModule = (api: Api) => {
  const { deps } = api;
  const { db, calendar: services } = deps;
  const rt = calendarRuntime(deps);
  const writes = new EventWrites(deps);
  const invitations = new InvitationService(deps, writes);
  const limit = searchLimiter();
  // The routes that ask the CalDAV server run at most DAV_PER_USER at once per user (the others wait).
  const dav = davRoute(api);

  // Plaintext HTTP only for a genuinely private address the admin allowed; the client enforces it again on
  // every connection, redirects included.
  async function serverUrlError(serverUrl: string, allowPrivate: boolean): Promise<string | null> {
    let parsed: URL;
    try {
      parsed = new URL(serverUrl);
    } catch {
      return 'Invalid server URL';
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return 'Server URL must be http(s).';
    if (parsed.protocol === 'http:') {
      if (!allowPrivate) return 'Server URL must use HTTPS.';
      if (!(await services.transport.validateHost(parsed.hostname, { allowPrivate: false }))) {
        return 'HTTPS is required for a public host; plaintext HTTP is only allowed for a private/local address.';
      }
    }
    return services.transport.validateHost(parsed.hostname, { allowPrivate });
  }

  /** The mail account's stored password stands in for a typed one; it never leaves the server. */
  async function mailPassword(userId: string, mailAccountId: string) {
    const mail = await findOwnedMailAccount(db, userId, mailAccountId);
    if (!mail) return { status: 404 as const, error: 'Not found' };
    if (mail.oauth_provider || !mail.auth_pass) {
      return { status: 400 as const, error: 'This mail account has no password to connect with' };
    }
    return {
      mail,
      username: mail.auth_user,
      password: decrypt(mail.auth_pass, services.encryptionKey, deps.log),
    };
  }

  async function saveAndSync(
    userId: string,
    v: { name: string; serverUrl: string; username: string; password: string; intervalMin?: number },
  ) {
    const id = await saveAccount(db, userId, {
      name: v.name,
      serverUrl: v.serverUrl,
      username: v.username,
      encryptedPassword: encrypt(v.password, services.encryptionKey) as string,
      intervalMin: clampInterval(v.intervalMin),
    });
    // Its calendars and events are there once this ends: the user's open windows read them then.
    const first = rt.sync
      .syncAccount(id)
      .finally(() => deps.hub.send(userId, { type: 'accounts_changed', kind: 'calendar' }));
    rt.background(first, deps.log, 'first sync');
    return publicAccount(
      (await loadAccount(db, userId, id)) as NonNullable<Awaited<ReturnType<typeof loadAccount>>>,
    );
  }

  // ── Accounts ──

  api.route(R['calendar.listAccounts'], async (c) => {
    return c.json((await listAccounts(db, c.get('userId'))).map(publicAccount), 200);
  });

  dav(
    R['calendar.addAccount'],
    async (c, { body }) => {
      const userId = c.get('userId');
      const { name, serverUrl, intervalMin, mailAccountId } = body;
      let { username, password } = body;
      let fromMail: OwnedMailAccount | null = null;
      if (mailAccountId != null) {
        if (password != null) return bad(c, 'Send either a password or a mail account, not both');
        const mail = await mailPassword(userId, mailAccountId);
        if ('error' in mail) return c.json({ error: mail.error }, mail.status);
        fromMail = mail.mail;
        password = mail.password ?? undefined;
        if (username == null || username === '') username = mail.username ?? undefined;
      }
      if (!serverUrl || !username || !password) {
        return bad(c, 'Server URL, username, and password are required');
      }
      const allowPrivate = await services.allowPrivateHosts();
      const urlErr = await serverUrlError(serverUrl, allowPrivate);
      if (urlErr) return bad(c, urlErr);
      if (fromMail && mailAccountId != null) {
        const { refusal } = await mailPasswordGate(deps, { userId, mailAccountId }, fromMail, serverUrl, {
          allowPrivate,
          storedPassword: password,
          confirmPassword: body.confirmPassword,
        });
        if (refusal) return c.json(refusal.body, refusal.status);
      }
      try {
        await rt.client.discoverCalendars({ serverUrl, username, password, allowPrivate });
      } catch (err) {
        const unreachable = unreachableAnswer((err as Error).message);
        if (!unreachable) return bad(c, (err as Error).message);
        deps.log.warn({ err }, 'calendar: account check could not reach the server');
        return bad(c, unreachable);
      }
      const label = name?.trim().slice(0, FALLBACK_NAME_MAX) || new URL(serverUrl).hostname;
      return c.json(
        await saveAndSync(userId, { name: label, serverUrl, username, password, intervalMin }),
        200,
      );
    },
    {
      onInvalid: messages(
        {
          serverUrl: 'Server URL, username, and password are required',
          username: 'Server URL, username, and password are required',
          password: 'Server URL, username, and password are required',
          name: 'Invalid name',
        },
        'Invalid request',
      ),
    },
  );

  api.route(R['calendar.listMailAccounts'], async (c) => {
    const rows = await listMailAccounts(db, c.get('userId'));
    return c.json(
      rows.map((m) => ({
        id: m.id,
        email: m.email_address,
        host: m.imap_host ?? '',
        username: m.auth_user ?? '',
        connected: m.connected,
      })),
      200,
    );
  });

  dav(
    R['calendar.addAccountFromMail'],
    async (c, { body }) => {
      const userId = c.get('userId');
      if (!UUID_RE.test(body.accountId)) return notFound(c);
      let { serverUrl } = body;
      if (serverUrl !== undefined && !serverUrl) return bad(c, 'Invalid server URL');
      const mail = await findOwnedMailAccount(db, userId, body.accountId);
      if (!mail) return notFound(c);
      if (mail.oauth_provider || !mail.auth_pass)
        return bad(c, 'This mail account has no password to connect with');
      const username = mail.auth_user ?? '';
      const password = decrypt(mail.auth_pass, services.encryptionKey, deps.log);
      if (!password) return bad(c, 'This mail account has no password to connect with');
      const allowPrivate = await services.allowPrivateHosts();
      if (serverUrl !== undefined) {
        const urlErr = await serverUrlError(serverUrl, allowPrivate);
        if (urlErr) return bad(c, urlErr);
      }
      // The URL comes from the client, which says it is what Add account found: the password goes there only
      // if a lookup here finds the same host. Otherwise the mail hosts are still tried.
      if (serverUrl !== undefined) {
        const { verdict, refusal } = await mailPasswordGate(
          deps,
          { userId, mailAccountId: body.accountId },
          mail,
          serverUrl,
          { allowPrivate, storedPassword: password, confirmPassword: body.confirmPassword },
        );
        if (verdict === 'no') {
          deps.log.warn({}, 'calendar from mail: the offered CalDAV server is not one the address names');
          serverUrl = undefined;
        } else if (refusal) {
          // An SRV target outside the domain: the user must confirm with the password, not be silently moved.
          return c.json(refusal.body, refusal.status);
        }
      }
      let found: { serverUrl: string } | null = null;
      try {
        if (serverUrl) {
          found = await rt.client
            .discoverCalendars({ serverUrl, username, password, allowPrivate })
            .then(() => ({ serverUrl: serverUrl as string }))
            .catch(() => null);
        }
        found ||= await rt.client.findCalDavServer(
          [mail.imap_host, mail.smtp_host].filter((h): h is string => !!h),
          { username, password, allowPrivate },
        );
      } catch (err) {
        return c.json({ error: (err as Error).message, code: 'no_caldav' }, 400);
      }
      return c.json(
        await saveAndSync(userId, {
          name: mail.email_address,
          serverUrl: found.serverUrl,
          username,
          password,
        }),
        200,
      );
    },
    {
      onInvalid: messages(
        { accountId: { error: 'Not found', status: 404 }, serverUrl: 'Invalid server URL' },
        'Invalid request',
      ),
    },
  );

  api.route(
    R['calendar.updateAccount'],
    async (c, { params, body }) => {
      const userId = c.get('userId');
      if (!UUID_RE.test(params.id) || !(await loadAccount(db, userId, params.id))) return notFound(c);
      const set: { name?: string; interval_min?: number; password?: string } = {};
      if (body.name?.trim()) set.name = body.name.trim().slice(0, FALLBACK_NAME_MAX);
      if (body.intervalMin != null) set.interval_min = clampInterval(body.intervalMin);
      if (body.password) set.password = encrypt(body.password, services.encryptionKey) as string;
      if (Object.keys(set).length) {
        await db
          .updateTable('caldav_accounts')
          .set(set)
          .where('id', '=', params.id)
          .where('user_id', '=', userId)
          .execute();
      }
      if (body.reminders !== undefined) await setAccountReminders(db, userId, params.id, body.reminders);
      return c.json(publicAccount((await loadAccount(db, userId, params.id)) as never), 200);
    },
    { onInvalid: idFirst('id') },
  );

  dav(R['calendar.syncAccount'], async (c, { params }) => {
    const userId = c.get('userId');
    const account = UUID_RE.test(params.id) ? await loadAccount(db, userId, params.id) : null;
    if (!account) return notFound(c);
    rt.invites.forgetScheduling(account.id);
    if (rt.sync.isSyncing(account.id)) return c.json({ error: 'A sync is already in progress' }, 409);
    const result = await rt.sync.syncAccount(account.id, { discover: true });
    return c.json(
      {
        ok: result.ok,
        ...(result.ok ? {} : { error: result.error }),
        account: publicAccount((await loadAccount(db, userId, account.id)) as never),
      },
      200,
    );
  });

  dav(R['calendar.testAccount'], async (c, { params, body }) => {
    const userId = c.get('userId');
    const account = UUID_RE.test(params.id) ? await loadAccount(db, userId, params.id) : null;
    if (!account) return notFound(c);
    const rate = deps.mailAccounts.rateLimiter.consume(`dav-test:${userId}`, DAV_TESTS_PER_MINUTE, 60_000);
    if (rate.limited) {
      c.header('Retry-After', String(Math.ceil(rate.resetMs / 1000)));
      return c.json({ error: 'Too many connection tests, try again in a minute' }, 429);
    }
    // The server of the saved account only: the stored password goes nowhere new.
    const password = body.password || decrypt(account.password, services.encryptionKey, deps.log);
    if (!password)
      return c.json({ ok: false, error: 'The stored password cannot be read: enter it again' }, 200);
    try {
      await rt.client.discoverCalendars({
        serverUrl: account.server_url,
        username: account.username,
        password,
        allowPrivate: await services.allowPrivateHosts(),
      });
      return c.json({ ok: true }, 200);
    } catch (err) {
      const message = (err as Error).message;
      return c.json({ ok: false, error: unreachableAnswer(message) ?? message }, 200);
    }
  });

  api.route(R['calendar.removeAccount'], async (c, { params }) => {
    if (!UUID_RE.test(params.id)) return notFound(c);
    const res = await db
      .deleteFrom('caldav_accounts')
      .where('id', '=', params.id)
      .where('user_id', '=', c.get('userId'))
      .executeTakeFirst();
    if (!res.numDeletedRows) return notFound(c);
    rt.invites.forgetScheduling(params.id);
    rt.sync.forgetDiscovery(params.id);
    return c.json({ ok: true as const }, 200);
  });

  // ── Calendars ──

  // Every calendar the user sees: their own, the ones subscribed to by URL, the ones shared with them.
  async function calendarsOf(userId: string, all: boolean) {
    const rows = await listCalendars(db, userId, all);
    // Calendars subscribed to by URL: read-only, each one its own account.
    const subscribed = await listSubscriptions(db, userId, all);
    // Calendars shared with the user and accepted: read-only, grouped under the owner (never the owner's account).
    const shared = (await sharedWithUser(db, userId)).filter((s) => s.status === 'active');
    return [
      ...rows.map(publicCalendar),
      ...subscribed.map(publicSubscription),
      ...shared.map((s) =>
        publicCalendar({
          id: s.calendar_id,
          account_id: s.share_id,
          account_name: s.owner_name || s.owner_email,
          name: s.name,
          display_name: null,
          server_color: null,
          color: s.color,
          ignored: false,
          visible: true,
          read_only: true,
        }),
      ),
    ];
  }

  // The colours of the other calendars the user sees (hidden ones aside) are not an event's to wear.
  async function colorAllowed(userId: string, calendarId: string, color: string): Promise<boolean> {
    const shown = (await calendarsOf(userId, false)).filter((cal) => !cal.ignored);
    return eventColorsFor(shown, calendarId, CALENDAR_COLORS).includes(color);
  }

  api.route(R['calendar.listCalendars'], async (c, { query }) => {
    const calendars = await calendarsOf(c.get('userId'), query.all === '1');
    const shown = calendars.filter((cal) => !cal.ignored);
    return c.json(
      calendars.map((cal) => ({ ...cal, eventColors: eventColorsFor(shown, cal.id, CALENDAR_COLORS) })),
      200,
    );
  });

  api.route(
    R['calendar.updateCalendar'],
    async (c, { params, body }) => {
      const userId = c.get('userId');
      if (!UUID_RE.test(params.id)) return notFound(c);
      const { visible, color, displayName, ignored, reminders } = body;
      if (color !== undefined && !COLOR_RE.test(color)) return bad(c, 'Invalid color');
      const name =
        displayName === undefined || displayName === null
          ? displayName
          : displayName.replace(/[\r\n]+/g, ' ').trim() || null;
      const before = await db
        .selectFrom('calendars')
        .select(['ignored', 'account_id'])
        .where('id', '=', params.id)
        .where('user_id', '=', userId)
        .executeTakeFirst();
      if (!before) {
        // A subscribed feed has no reminders to switch: its events are never read by the pusher.
        const sub = await updateSubscription(db, userId, params.id, {
          visible,
          color,
          displayName: name,
          ignored,
        });
        if (!sub) return notFound(c);
        if (sub.unignored) {
          const sd = subscriptionDeps(deps);
          rt.background(
            refreshSubscription(sd, sub.row),
            deps.log,
            'refresh after un-ignoring a subscription',
          );
        }
        return c.json(publicSubscription(sub.row), 200);
      }
      const set: Record<string, unknown> = {};
      if (visible !== undefined) set.visible = visible;
      if (color !== undefined) set.color = color;
      if (displayName !== undefined) set.display_name = name;
      if (ignored !== undefined) {
        set.ignored = ignored;
        if (ignored !== before.ignored) set.ctag = null;
      }
      if (Object.keys(set).length) {
        await db
          .updateTable('calendars')
          .set(set)
          .where('id', '=', params.id)
          .where('user_id', '=', userId)
          .execute();
      }
      if (reminders !== undefined) await setCalendarReminders(db, userId, params.id, reminders);
      // Ignoring drops the calendar's events; taking it back fetches them again.
      if (ignored === true && !before.ignored) {
        await db.deleteFrom('calendar_events').where('calendar_id', '=', params.id).execute();
      }
      if (ignored === false && before.ignored) {
        rt.background(rt.sync.syncAccount(before.account_id), deps.log, 'sync after un-ignoring a calendar');
      }
      return c.json(publicCalendar(await loadCalendarRow(db, params.id)), 200);
    },
    {
      onInvalid: idFirst(
        'id',
        messages(
          {
            color: 'Invalid color',
            displayName: 'Invalid name',
            ignored: 'Invalid value',
            visible: 'Invalid value',
            reminders: 'Invalid value',
          },
          'Invalid request',
        ),
      ),
    },
  );

  // ── Reading events ──

  const withEventFields = (
    occ: Awaited<ReturnType<typeof expandResourceAsync>>[number],
    row: { id: string; calendar_id: string; read_only: boolean; ical: string },
    mine: Set<string>,
  ) => ({
    ...occ,
    ...(importedGuests(row.ical).size > 0 ? { guestsImported: true } : {}),
    id: `${row.id}:${occ.recurrenceId || ''}`,
    eventId: row.id,
    calendarId: row.calendar_id,
    readOnly: row.read_only,
    color: eventColorIn(occ.color, CALENDAR_COLORS),
    ...roleOf(occ, mine),
  });

  api.route(
    R['calendar.createCalendar'],
    async (c, { body }) => {
      const off = calendarWritesOff(c);
      if (off) return off;
      const userId = c.get('userId');
      if (!UUID_RE.test(body.accountId)) return notFound(c);
      const name = body.name.replace(/[\r\n]+/g, ' ').trim();
      if (!name || name.length > 200) return bad(c, 'Invalid name');
      if (body.color !== undefined && !COLOR_RE.test(body.color)) return bad(c, 'Invalid color');
      const found = await loadAccount(db, userId, body.accountId);
      if (!found) return notFound(c);
      const account = { ...found, user_id: userId };
      try {
        const creds = await rt.sync.credentialsFor(account);
        const home = await rt.sync.calendarHome(account, creds);
        const url = new URL(`${randomUUID()}/`, home.endsWith('/') ? home : `${home}/`).href;
        await rt.client.makeCalendar(url, creds, { name, color: body.color ?? null });
        const row = await kyselySyncStore(db).upsertCalendar(account, url, {
          url,
          name,
          color: body.color?.toLowerCase() ?? null,
          ctag: null,
          readOnly: false,
        });
        if (body.color) {
          await db
            .updateTable('calendars')
            .set({ color: body.color.toLowerCase() })
            .where('id', '=', row.id)
            .execute();
        }
        return c.json(publicCalendar(await loadCalendarRow(db, row.id)), 200);
      } catch (err) {
        return fail(c, await writeFailure(deps, err, account.id));
      }
    },
    {
      onInvalid: messages(
        { name: 'Invalid name', color: 'Invalid color', accountId: { error: 'Not found', status: 404 } },
        'Invalid request',
      ),
    },
  );

  api.route(R['calendar.deleteCalendar'], async (c, { params }) => {
    const userId = c.get('userId');
    // Unsubscribing writes to no calendar server: CALDAV_READ_ONLY does not hold it back.
    if (UUID_RE.test(params.id) && (await removeSubscription(db, userId, params.id))) {
      return c.json({ ok: true as const }, 200);
    }
    const off = calendarWritesOff(c);
    if (off) return off;
    if (!UUID_RE.test(params.id)) return notFound(c);
    const calendar = await db
      .selectFrom('calendars as c')
      .innerJoin('caldav_accounts as a', 'a.id', 'c.account_id')
      .select(['c.id', 'c.url', 'c.read_only', 'c.account_id', 'a.server_url', 'a.username', 'a.password'])
      .where('c.id', '=', params.id)
      .where('c.user_id', '=', userId)
      .executeTakeFirst();
    if (!calendar) return notFound(c);
    if (calendar.read_only) return fail(c, readOnly());
    try {
      const creds = await writes.credentialsFor({ ...calendar, id: calendar.account_id, user_id: userId });
      await rt.client.deleteCalendar(calendar.url, creds);
    } catch (err) {
      return fail(c, await writeFailure(deps, err, calendar.account_id));
    }
    // Events go with the row (ON DELETE CASCADE).
    await db.deleteFrom('calendars').where('id', '=', calendar.id).where('user_id', '=', userId).execute();
    return c.json({ ok: true as const }, 200);
  });

  api.route(
    R['calendar.listEvents'],
    async (c, { query }) => {
      const userId = c.get('userId');
      const fromMs = Date.parse(query.from);
      const toMs = Date.parse(query.to);
      if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || toMs <= fromMs)
        return bad(c, 'Invalid date range');
      if (toMs - fromMs > MAX_WINDOW_MS) return bad(c, 'Date range too large');
      const floatingTz = typeof query.tz === 'string' && query.tz.length < 100 ? query.tz : null;
      const rows = await shownEventRows(db, userId, { fromMs, toMs });
      const mine = new Set(await rt.invites.knownAddresses(userId));
      const events = [];
      // This process also runs the mail engine: a large calendar or a long series must not hold it up.
      const pause = eventLoopYielder();
      const quota = new OccurrenceQuota();
      for (const row of rows) {
        await pause();
        try {
          const opts = { floatingTz, ...quota.next() };
          for (const occ of quota.keep(await expandResourceAsync(row.ical, fromMs, toMs, opts, pause))) {
            events.push(withEventFields(occ, row, mine));
          }
        } catch (err) {
          deps.log.warn({ err, eventId: row.id }, 'calendar: could not expand an event');
        }
      }
      if (quota.truncated) {
        deps.log.warn({ userId, events: events.length }, 'calendar: too many occurrences, some left out');
        return c.json({ events, truncated: true }, 200);
      }
      return c.json({ events }, 200);
    },
    { onInvalid: messages({}, 'Invalid date range') },
  );

  // A reminder is due before (or after) its occurrence: the rows read reach that far around the window.
  api.route(
    R['calendar.dueReminders'],
    async (c, { query }) => {
      const userId = c.get('userId');
      const fromMs = Date.parse(query.from);
      const toMs = Date.parse(query.to);
      if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || toMs <= fromMs)
        return bad(c, 'Invalid date range');
      if (toMs - fromMs > MAX_REMINDER_WINDOW_MS) return bad(c, 'Date range too large');
      const settings = await reminderSettings(db, userId);
      const floatingTz =
        query.tz === undefined ? (settings.zone ?? null) : query.tz.length < 100 ? query.tz : null;
      const defaultMinutes = settings.defaultMinutes;
      // Events with a VALARM within its reach of the window; with the default on, also every event that starts
      // within the default's reach (specs/api/calendar.md#calendarduereminders).
      const near = defaultReach(defaultMinutes);
      const rows = await db
        .selectFrom('calendar_events as e')
        .innerJoin('calendars as c', 'c.id', 'e.calendar_id')
        .select(['e.id', 'e.calendar_id', 'e.ical'])
        .where('e.user_id', '=', userId)
        .where('c.visible', '=', true)
        .where('c.ignored', '=', false)
        // Calendars (and accounts) whose reminders the user switched off ring nowhere, the page's toast included.
        .where(sql<boolean>`(${remindersOnSql})`)
        .where((eb) => {
          const alarms = eb.and([
            eb('e.ical', 'ilike', '%BEGIN:VALARM%'),
            eb('e.range_start', '<', new Date(toMs + REMINDER_REACH_MS)),
            eb.or([
              eb('e.range_end', 'is', null),
              eb('e.range_end', '>', new Date(fromMs - REMINDER_REACH_MS)),
            ]),
          ]);
          if (near === 0) return alarms;
          return eb.or([
            alarms,
            eb.and([
              eb('e.range_start', '<', new Date(toMs + near)),
              eb.or([eb('e.range_end', 'is', null), eb('e.range_end', '>', new Date(fromMs))]),
            ]),
          ]);
        })
        .execute();
      const myEmails = rows.length > 0 ? await rt.invites.knownAddresses(userId) : [];
      const reminders = [];
      const pause = eventLoopYielder();
      const quota = new StepQuota();
      for (const row of rows) {
        await pause();
        try {
          const opts = { floatingTz, defaultMinutes, myEmails, steps: quota.take() };
          for (const due of await remindersBetween(row.ical, fromMs, toMs, opts, pause)) {
            reminders.push({
              key: `${row.id}|${due.recurrenceId ?? ''}|${Math.floor(Date.parse(due.at) / 60_000)}`,
              eventId: row.id,
              calendarId: row.calendar_id,
              ...due,
            });
          }
        } catch (err) {
          deps.log.warn({ err, eventId: row.id }, 'calendar: could not read the reminders of an event');
        }
      }
      reminders.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
      return c.json({ reminders }, 200);
    },
    { onInvalid: messages({}, 'Invalid date range') },
  );

  // ── Reminders of one event, and the defaults of each calendar ──

  api.route(
    R['calendar.getEventReminders'],
    async (c, { params, query }) => {
      const event = await writes.event(c.get('userId'), params.eventId);
      if (!event) return c.json({ error: 'Event not found' }, 404);
      const recurrenceId = query.recurrenceId || null;
      if (recurrenceId !== null && !RID_RE.test(recurrenceId))
        return c.json({ error: 'Event not found' }, 404);
      try {
        return c.json({ reminders: eventReminders(event.ical, recurrenceId) }, 200);
      } catch (err) {
        deps.log.warn({ err, eventId: event.id }, 'calendar: could not read the reminders of an event');
        return c.json({ error: 'Event not found' }, 404);
      }
    },
    { onInvalid: idFirst('eventId') },
  );

  dav(
    R['calendar.setEventReminders'],
    async (c, { params, body }) => {
      if (!UUID_RE.test(params.eventId)) return notFound(c);
      const off = calendarWritesOff(c);
      if (off) return off;
      const userId = c.get('userId');
      const event = await writes.event(userId, params.eventId);
      if (!event) return c.json({ error: 'Event not found' }, 404);
      if (event.read_only) return fail(c, readOnly());
      const scope = scopeOf(body.scope);
      // The occurrences after one belong to the series `calendar.updateEvent` split off: set on that one.
      if (scope === null || scope === 'following') return unsupportedScope(c);
      const recurrenceId = body.recurrenceId ?? null;
      if (recurrenceId !== null && !RID_RE.test(recurrenceId)) return bad(c, 'Invalid occurrence');
      if (scope === 'this' && !recurrenceId) return bad(c, 'Editing one occurrence needs its id');
      const reminders: EventReminder[] = [];
      for (const r of body.reminders) {
        if (r.kind === 'relative') reminders.push(r);
        else {
          const ms = Date.parse(r.at);
          if (!Number.isFinite(ms)) return bad(c, 'Invalid reminder');
          reminders.push({ kind: 'absolute', at: new Date(ms).toISOString() });
        }
      }
      try {
        const ical = setEventReminders(event.ical, reminders, { scope, recurrenceId });
        const creds = await writes.credentialsFor(event);
        const etag = await writes.versionOf(event, creds);
        await writes.putKeepingMarkers(event.href, ical, creds, etag);
        await writes.storeFromServer(event.calendar_id, event.user_id, event.href, ical, creds);
        return c.json({ ok: true as const }, 200);
      } catch (err) {
        return fail(c, await writeFailure(deps, err, event.account_id));
      }
    },
    { onInvalid: idFirst('eventId', messages({ recurrenceId: 'Invalid occurrence' }, 'Invalid reminder')) },
  );

  api.route(R['calendar.listReminderDefaults'], async (c) => {
    const userId = c.get('userId');
    const [row, calendars] = await Promise.all([
      db
        .selectFrom('users')
        .select(sql<unknown>`preferences->${DEFAULTS_KEY}`.as('defaults'))
        .where('id', '=', userId)
        .executeTakeFirst(),
      db.selectFrom('calendars').select('id').where('user_id', '=', userId).execute(),
    ]);
    const stored =
      row?.defaults && typeof row.defaults === 'object' && !Array.isArray(row.defaults)
        ? (row.defaults as Record<string, unknown>)
        : {};
    // A calendar removed since, or an entry the server did not write itself, is left out.
    const defaults = [];
    for (const { id } of calendars) {
      const list = stored[id];
      if (!Array.isArray(list)) continue;
      const reminders = list.flatMap((r) => {
        const minutes = (r as { kind?: unknown; minutes?: unknown } | null)?.minutes;
        return (r as { kind?: unknown } | null)?.kind === 'relative' &&
          Number.isInteger(minutes) &&
          (minutes as number) >= 0 &&
          (minutes as number) <= MAX_REMINDER_MINUTES
          ? [{ kind: 'relative' as const, minutes: minutes as number }]
          : [];
      });
      if (reminders.length) defaults.push({ calendarId: id, reminders });
    }
    return c.json({ defaults }, 200);
  });

  api.route(
    R['calendar.setReminderDefaults'],
    async (c, { params, body }) => {
      const userId = c.get('userId');
      if (!UUID_RE.test(params.id)) return notFound(c);
      if (body.reminders.some((r) => r.kind !== 'relative')) {
        return bad(c, 'Default reminders must be relative');
      }
      const calendar = await loadCalendar(db, userId, params.id);
      if (!calendar) return c.json({ error: 'Calendar not found' }, 404);
      const minutes = [...new Set(body.reminders.flatMap((r) => (r.kind === 'relative' ? [r.minutes] : [])))];
      const current = sql`COALESCE(preferences->${DEFAULTS_KEY}, '{}'::jsonb)`;
      const next = minutes.length
        ? sql`${current} || jsonb_build_object(${calendar.id}::text, ${JSON.stringify(
            minutes.map((m) => ({ kind: 'relative', minutes: m })),
          )}::jsonb)`
        : sql`${current} - ${calendar.id}::text`;
      await db
        .updateTable('users')
        .set({
          preferences: sql`jsonb_set(COALESCE(preferences, '{}'::jsonb), ${`{${DEFAULTS_KEY}}`}::text[], ${next})`,
        })
        .where('id', '=', userId)
        .execute();
      return c.json({ ok: true as const }, 200);
    },
    { onInvalid: idFirst('id', messages({}, 'Invalid reminder')) },
  );

  api.route(
    R['calendar.searchEvents'],
    async (c, { query }) => {
      const userId = c.get('userId');
      const q = query.q.trim();
      if (q.length < 2 || q.length > 200) return bad(c, 'Invalid search');
      const rate = limit(userId);
      if (rate.limited) {
        c.header('Retry-After', String(rate.retryAfter));
        return c.json({ error: 'Too many searches, try again in a minute' }, 429);
      }
      // Checked once: a zone Intl does not know would fail, and log, for every floating event searched.
      const floatingTz = zoneName(query.tz);
      const { hits, truncated } = await searchEvents(db, userId, q, {
        floatingTz,
        onSkip: (id, err) => deps.log.warn({ err, eventId: id }, 'calendar: could not search an event'),
      });
      const mine = new Set(await rt.invites.knownAddresses(userId));
      const events = hits.map(({ occ, upcoming, row }) => ({
        ...withEventFields(occ, row, mine),
        upcoming,
      }));
      return c.json({ events, truncated }, 200);
    },
    { onInvalid: messages({}, 'Invalid search') },
  );

  // ── Writing events ──

  const invalidFields = attendeeFirst(
    messages(
      {
        summary: 'Invalid title',
        location: 'Invalid location',
        description: 'Invalid description',
        start: 'Invalid dates',
        end: 'Invalid dates',
        allDay: 'Invalid dates',
        timezone: 'Invalid time zone',
        recurrence: 'Invalid recurrence',
        attendees: 'Invalid attendees',
        reminderMinutes: 'Invalid reminder',
        color: 'Invalid color',
        recurrenceId: 'Invalid occurrence',
        status: 'Invalid answer',
        calendarId: { error: 'Calendar not found', status: 404 },
        lang: 'Invalid request',
        mailLabels: 'Invalid request',
      },
      'Invalid request',
    ),
  );
  // Create has no event id; the routes on `/events/:eventId` reject a malformed one first, as the old router did.
  const invalidEvent = invalidFields;
  const invalidOnEvent = idFirst('eventId', invalidFields);

  dav(
    R['calendar.createEvent'],
    async (c, { body }) => {
      const off = calendarWritesOff(c);
      if (off) return off;
      const userId = c.get('userId');
      const calendar = await loadCalendar(db, userId, body.calendarId);
      if (!calendar) return c.json({ error: 'Calendar not found' }, 404);
      if (calendar.read_only) return fail(c, readOnly());
      const parsed = eventInput(body, { requireDates: true });
      if (parsed.error) return c.json(parsed.error, 400);
      const input = parsed.input as NonNullable<typeof parsed.input>;
      const key = createKeyOf(c);
      if (key instanceof Response) return key;
      const event = new NewEvent(deps, writes, userId, calendar, input, mailOptions(body));
      const allowed = !input.color || (await colorAllowed(userId, calendar.id, input.color));
      // With a key, only a creation still to be made is refused: the palette may have changed since the first try.
      if (!allowed && !key) return c.json(colorUnavailable, 400);
      try {
        if (!key) {
          await event.prepare();
          const eventId = await event.create();
          return c.json({ ok: true as const, eventId, ...(await event.tell(eventId, true)) }, 200);
        }
        const made = await event.createOnce(key, allowed);
        if (!made.made) return c.json(createRefusal(made), 409);
        return c.json({ ok: true as const, eventId: made.id, ...made.answer }, 200);
      } catch (err) {
        if (err instanceof ColorUnavailableError) return c.json(colorUnavailable, 400);
        return fail(c, await writeFailure(deps, err, calendar.account_id));
      }
    },
    { onInvalid: invalidEvent },
  );

  dav(
    R['calendar.updateEvent'],
    async (c, { params, body }) => {
      // A malformed id is the generic 404 the old router.param gave, before anything else.
      if (!UUID_RE.test(params.eventId)) return notFound(c);
      const off = calendarWritesOff(c);
      if (off) return off;
      const userId = c.get('userId');
      const event = await writes.event(userId, params.eventId);
      if (!event) return c.json({ error: 'Event not found' }, 404);
      if (event.read_only) return fail(c, readOnly());
      const parsed = eventInput(body, { requireDates: false });
      if (parsed.error) return c.json(parsed.error, 400);
      const input = parsed.input as NonNullable<typeof parsed.input>;
      const scope = scopeOf(body.scope);
      if (scope === null) return unsupportedScope(c);
      const recurrenceId = body.recurrenceId ?? null;
      if (recurrenceId !== null && !RID_RE.test(recurrenceId)) return bad(c, 'Invalid occurrence');
      if (scope === 'this' && (!recurrenceId || input.start === undefined)) {
        return bad(c, 'Editing one occurrence needs its id and dates');
      }
      if (scope === 'following' && !recurrenceId) {
        return bad(c, 'Editing the following occurrences needs the id of the first');
      }
      const moveTo = body.calendarId && body.calendarId !== event.calendar_id ? body.calendarId : null;
      let target: CalendarForWrite | null = null;
      if (moveTo) {
        if (scope === 'this') return bad(c, 'One occurrence cannot move to another calendar');
        target = await loadCalendar(db, userId, moveTo);
        if (!target) return c.json({ error: 'Calendar not found' }, 404);
        if (target.read_only) return fail(c, readOnly());
      }
      if (input.color && !(await colorAllowed(userId, target?.id ?? event.calendar_id, input.color))) {
        return c.json(colorUnavailable, 400);
      }
      // The last refusal: an app answers it by a delete and a creation there, which must not be refused in its turn.
      if (target && target.account_id !== event.account_id) return c.json(otherAccount, 400);
      try {
        const before = inviteInfo(event.ical);
        let creds: Awaited<ReturnType<typeof writes.credentialsFor>>;
        let plan: Awaited<ReturnType<typeof writes.planFor>>['plan'] | null = null;
        let asAttendee = false;
        if (input.attendees !== undefined || before.attendees.length) {
          ({ creds, plan } = await writes.planFor(userId, event));
          const mine = before.organizer && plan.myEmails.includes(before.organizer);
          if (before.organizer && !mine) {
            if (input.attendees !== undefined) {
              return c.json(
                { error: 'Only the organizer can change who is invited', code: 'not_organizer' },
                403,
              );
            }
            plan = null;
            asAttendee = before.attendees.length > 0;
          }
          if (plan && before.organizer && mine)
            plan.organizer = {
              ...plan.organizer,
              email: before.organizer,
              name: plan.organizer?.name ?? null,
            };
          input.organizer = plan?.organizer;
        } else {
          creds = await writes.credentialsFor(event);
        }
        if (scope === 'following') {
          // A split makes a new series for the attendees: only the organizer can.
          if (asAttendee) {
            return c.json(
              { error: 'Only the organizer can change when this happens', code: 'not_organizer_time' },
              403,
            );
          }
          const split = splitSeries(event.ical, input, { recurrenceId: recurrenceId as string });
          // Null: the occurrence is the first, so the following ones are the whole series, edited below.
          if (split) {
            const home = target ?? { id: event.calendar_id, user_id: event.user_id, url: event.calendar_url };
            const etag = await writes.versionOf(event, creds);
            const put = await rt.client.putEvent(writes.hrefFor(home.url, split.uid), split.after, creds, {
              create: true,
            });
            try {
              await writes.putKeepingMarkers(event.href, split.before, creds, etag);
            } catch (err) {
              // The old series is as it was: the new one would double its occurrences from the split on.
              try {
                const made = put.etag ?? (await rt.client.getEvent(put.url, creds))?.etag;
                await rt.client.deleteEvent(put.url, creds, { etag: made });
              } catch (undo) {
                deps.log.warn({ err: undo }, 'calendar: could not remove the new series of a failed split');
              }
              throw err;
            }
            await writes.storeFromServer(event.calendar_id, event.user_id, event.href, split.before, creds);
            const eventId = await writes.storeFromServer(
              home.id,
              home.user_id,
              put.url,
              split.after,
              creds,
              put.etag,
            );
            // The old series' guests get it shortened; the new series is an invitation of its own (RFC 5546
            // has no "this and future" every client reads), an update for those who were invited already.
            const guests = inviteInfo(split.after).attendees;
            const kept = guests.filter((e) => before.attendees.includes(e));
            const added = guests.filter((e) => !before.attendees.includes(e));
            const mailed = await writes.mailAfterWrite(
              userId,
              plan,
              [
                { to: before.attendees, method: 'REQUEST', ics: split.before, kind: 'update' },
                { to: kept, method: 'REQUEST', ics: split.after, kind: 'update' },
                { to: added, method: 'REQUEST', ics: split.after, kind: 'invite' },
              ],
              mailOptions(body),
            );
            return c.json({ ok: true as const, eventId, ...mailed }, 200);
          }
        }
        const ical = applyEdit(event.ical, input, {
          scope: scope === 'this' ? 'this' : 'all',
          recurrenceId,
          asAttendee,
        });
        // An attendee's copy at another time would no longer be the meeting the organizer holds.
        if (asAttendee && eventTimes(ical) !== eventTimes(event.ical)) {
          return c.json(
            { error: 'Only the organizer can change when this happens', code: 'not_organizer_time' },
            403,
          );
        }
        const etag = await writes.versionOf(event, creds);
        if (target) {
          await writes.moveToCalendar(event, target, ical, creds, etag);
        } else {
          await writes.putKeepingMarkers(event.href, ical, creds, etag);
          await writes.storeFromServer(event.calendar_id, event.user_id, event.href, ical, creds);
        }
        const after = inviteInfo(ical);
        const removed = before.attendees.filter((e) => !after.attendees.includes(e));
        const changed = inviteContent(ical) !== inviteContent(event.ical);
        const mailed = await writes.mailAfterWrite(
          userId,
          plan,
          [
            { to: removed, method: 'CANCEL', ics: event.ical, kind: 'cancel', only: removed },
            {
              to: changed ? after.attendees : [],
              method: 'REQUEST',
              ics: ical,
              kind: before.attendees.length ? 'update' : 'invite',
            },
          ],
          mailOptions(body),
        );
        return c.json({ ok: true as const, ...mailed }, 200);
      } catch (err) {
        return fail(c, await writeFailure(deps, err, event.account_id));
      }
    },
    { onInvalid: invalidOnEvent },
  );

  dav(
    R['calendar.deleteEvent'],
    async (c, { params, query, body }) => {
      // A malformed id is the generic 404 the old router.param gave, before anything else.
      if (!UUID_RE.test(params.eventId)) return notFound(c);
      const off = calendarWritesOff(c);
      if (off) return off;
      const userId = c.get('userId');
      const event = await writes.event(userId, params.eventId);
      if (!event) return c.json({ error: 'Event not found' }, 404);
      if (event.read_only) return fail(c, readOnly());
      const { recurrenceId } = query;
      const scope = scopeOf(query.scope);
      if (scope === null) return unsupportedScope(c);
      if (badZone(body)) return bad(c, 'Invalid time zone');
      if (scope !== 'all' && (typeof recurrenceId !== 'string' || !RID_RE.test(recurrenceId))) {
        return bad(c, 'Invalid occurrence');
      }
      try {
        const before = inviteInfo(event.ical);
        let creds: Awaited<ReturnType<typeof writes.credentialsFor>>;
        let plan: Awaited<ReturnType<typeof writes.planFor>>['plan'] | null = null;
        if (before.attendees.length && before.organizer) {
          ({ creds, plan } = await writes.planFor(userId, event));
          if (!plan.myEmails.includes(before.organizer)) plan = null;
          else
            plan.organizer = {
              ...plan.organizer,
              email: before.organizer,
              name: plan.organizer?.name ?? null,
            };
        } else {
          creds = await writes.credentialsFor(event);
        }
        // `following` ends the series before the occurrence; nothing is left when it is the first one.
        const remaining =
          scope === 'this'
            ? removeOccurrence(event.ical, recurrenceId as string)
            : scope === 'following'
              ? truncateSeries(event.ical, recurrenceId as string)
              : null;
        const etag = await writes.versionOf(event, creds);
        const cancelled =
          remaining && plan && scope === 'this'
            ? occurrenceOnly(event.ical, recurrenceId as string)
            : event.ical;
        if (remaining) {
          await rt.client.putEvent(event.href, remaining, creds, { etag });
          await writes.storeFromServer(event.calendar_id, event.user_id, event.href, remaining, creds);
        } else {
          await rt.client.deleteEvent(event.href, creds, { etag });
          await writes.dropLocal(event);
          await forgetCreated(db, userId, event.uid);
        }
        const mailed = await writes.mailAfterWrite(
          userId,
          plan,
          // A shortened series is sent as the update it is: few clients read a CANCEL with RANGE=THISANDFUTURE.
          remaining && scope === 'following'
            ? [{ to: inviteInfo(remaining).attendees, method: 'REQUEST', ics: remaining, kind: 'update' }]
            : [{ to: inviteInfo(cancelled).attendees, method: 'CANCEL', ics: cancelled, kind: 'cancel' }],
          mailOptions(body),
        );
        return c.json({ ok: true as const, ...mailed }, 200);
      } catch (err) {
        return fail(c, await writeFailure(deps, err, event.account_id));
      }
    },
    { onInvalid: invalidOnEvent },
  );

  dav(
    R['calendar.replyEvent'],
    async (c, { params, body }) => {
      // A malformed id is the generic 404 the old router.param gave, before anything else.
      if (!UUID_RE.test(params.eventId)) return notFound(c);
      const off = calendarWritesOff(c);
      if (off) return off;
      const userId = c.get('userId');
      const event = await writes.event(userId, params.eventId);
      if (!event) return c.json({ error: 'Event not found' }, 404);
      if (event.read_only) return fail(c, readOnly());
      if (badZone(body)) return bad(c, 'Invalid time zone');
      const unlock = invitations.lock(userId, event.uid ?? event.id);
      if (!unlock) return beingAnswered(c);
      try {
        // Read again: another answer may have ended since.
        const now = await writes.event(userId, event.id);
        if (!now) return c.json({ error: 'Event not found' }, 404);
        const mailed = await writes.answerEvent(userId, now, body.status, mailOptions(body));
        return c.json({ ok: true as const, ...mailed }, 200);
      } catch (err) {
        return fail(c, await writeFailure(deps, err, event.account_id));
      } finally {
        unlock();
      }
    },
    { onInvalid: invalidOnEvent },
  );

  // ── Invitations ──

  api.route(R['calendar.listInvitations'], async (c) => {
    try {
      return c.json(await invitations.list(c.get('userId')), 200);
    } catch (err) {
      deps.log.warn({ err }, 'calendar: invitations failed');
      return c.json({ error: 'Could not load invitations' }, 500);
    }
  });

  api.route(R['calendar.getMessageInvitation'], async (c, { params }) => {
    if (!UUID_RE.test(params.id)) return notFound(c);
    try {
      const invitation = await invitations.forMessage(c.get('userId'), params.id);
      if (invitation === undefined) return notFound(c);
      return c.json({ invitation } as never, 200);
    } catch (err) {
      deps.log.warn({ err }, 'calendar: the invitation of a mail could not be read');
      return c.json({ error: 'Could not load the invitation' }, 500);
    }
  });

  dav(
    R['calendar.addInvitation'],
    async (c, { body }) => {
      const off = calendarWritesOff(c);
      if (off) return off;
      const userId = c.get('userId');
      const { uid, calendarId } = body;
      const unlock = invitations.lock(userId, uid);
      if (!unlock) return beingAnswered(c);
      try {
        const inv = await invitations.find(userId, body);
        if (!inv) return c.json({ error: 'This invitation is no longer open', code: 'gone' }, 404);
        const added = await invitations.addToCalendar(userId, inv, calendarId);
        if ('error' in added) return fail(c, await writeFailure(deps, added.error, added.accountId));
        if ('noCalendar' in added) {
          return c.json({ error: 'No calendar can take this event', code: 'no_calendar' }, 404);
        }
        return c.json({ ok: true as const, ...added }, 200);
      } finally {
        unlock();
      }
    },
    {
      onInvalid: messages(
        {
          uid: 'Invalid invitation',
          recurrenceId: 'Invalid occurrence',
          calendarId: { error: 'Calendar not found', status: 404 },
        },
        'Invalid request',
      ),
    },
  );

  dav(
    R['calendar.replyInvitation'],
    async (c, { body }) => {
      const userId = c.get('userId');
      const { uid, status, calendarId } = body;
      if (calendarId != null && !UUID_RE.test(calendarId)) return bad(c, 'Invalid calendar');
      if (badZone(body)) return bad(c, 'Invalid time zone');
      const unlock = invitations.lock(userId, uid);
      if (!unlock) return beingAnswered(c);
      try {
        const inv = await invitations.find(userId, body);
        if (!inv) return c.json({ error: 'This invitation is no longer open', code: 'gone' }, 404);
        // The same answer again: the organizer has it, unless the calendar's copy holds one whose mail failed.
        if (
          inv.status === status &&
          !(inv.source === 'calendar' && (await writes.untold(userId, inv.uid, inv.recurrenceId)))
        ) {
          return c.json({ ok: true as const, unchanged: true as const }, 200);
        }
        if (inv.source === 'calendar') {
          const writesOff = calendarWritesOff(c);
          if (writesOff) return writesOff;
          const event = inv.eventId ? await writes.event(userId, inv.eventId) : null;
          if (!event) return c.json({ error: 'Event not found', code: 'gone' }, 404);
          try {
            const mailed = await writes.answerEvent(
              userId,
              event,
              status,
              mailOptions(body),
              inv.recurrenceId,
            );
            return c.json({ ok: true as const, ...mailed }, 200);
          } catch (err) {
            return fail(c, await writeFailure(deps, err, event.account_id));
          }
        }
        // Known only from mail: the answer is the REPLY itself, so nothing happens while sending is off.
        const off = sendingOff(c);
        if (off) return off;
        try {
          const done = await invitations.answerMail(userId, inv, status, mailOptions(body), calendarId);
          return c.json({ ok: true as const, ...done }, 200);
        } catch (err) {
          if (err instanceof Error && err.name === 'NoSenderError') {
            return c.json({ error: err.message, code: 'no_sender' }, 400);
          }
          if (isSmtpDisabledError(err)) return c.json({ error: err.message, code: err.code }, 503);
          return c.json({ error: (err as Error).message }, 502);
        }
      } catch (err) {
        deps.log.warn({ err }, 'calendar: answering an invitation failed');
        return c.json({ error: 'Could not answer the invitation' }, 500);
      } finally {
        unlock();
      }
    },
    {
      onInvalid: messages(
        {
          uid: 'Invalid invitation',
          recurrenceId: 'Invalid occurrence',
          status: 'Invalid answer',
          calendarId: 'Invalid calendar',
        },
        'Invalid request',
      ),
    },
  );
};
