// What a change in a large conversation costs, and who gets what: a fixed number of queries whatever the members,
// and for each member exactly what a reading made for them alone gives.
import type { WsServerEvent } from '@plimail/contract';
import type { Database } from '@plimail/core';
import { PushStore } from '@plimail/push';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AppDeps } from '../env.ts';
import { PgSessionStore } from '../pgSessionStore.ts';
import { tellChanged } from '../routes/chat.ts';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { subscribeBrowser } from '../testing/push.ts';
import { ChatPresenceTracker } from './presence.ts';
import { type ChatPushDeps, createChatPusher } from './push.ts';
import { chatPushReads } from './pushReads.ts';
import { reactionsForEach, reactionsOf } from './reactions.ts';
import { settingsOf } from './settings.ts';
import {
  createTeam,
  deleteMessage,
  insertMessage,
  markRead,
  messageOf,
  unreadTotal,
  unreadTotalOfUser,
  unreadTotalsOfUsers,
} from './store.ts';

let t: TestDb;
let n = 0;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(() => t?.close());

const q = async (text: string, values: unknown[] = []) => (await t.pool.query(text, values)).rows;
const log = { info() {}, warn() {}, error() {}, debug() {} } as never;

/** The database with a count of its queries. */
function counted() {
  const seen = { queries: 0 };
  const db = t.db.withPlugin({
    transformQuery: (a) => {
      seen.queries++;
      return a.node;
    },
    transformResult: async (a) => a.result,
  }) as Database;
  return { db, seen };
}

/** An org of `members`, the last two of them external, in one team with one message. */
async function world(members: number) {
  const org = (await q("INSERT INTO chat_orgs (name) VALUES ('o') RETURNING id"))[0].id as string;
  const ids: string[] = [];
  for (let i = 0; i < members; i++) {
    const [u] = await q("INSERT INTO users (username, password_hash) VALUES ($1, 'x') RETURNING id", [
      `p${++n}`,
    ]);
    ids.push(u.id);
    if (i < members - 2)
      await q('INSERT INTO chat_org_members (org_id, user_id, role) VALUES ($1, $2, $3)', [
        org,
        u.id,
        i ? 'member' : 'admin',
      ]);
    else
      await q('INSERT INTO chat_org_people (org_id, user_id, external) VALUES ($1, $2, true)', [org, u.id]);
  }
  const team = await createTeam(t.db, org, ids[0] as string, `t${n}`, ids, false, true);
  const message = await insertMessage(t.db, org, team.id, {
    authorId: ids[0] as string,
    authorName: 'p',
    webhookId: null,
    text: 'https://example.test',
    card: null,
    mentions: [ids[2] as string],
  });
  const react = (userId: string, emoji: string) =>
    q(
      'INSERT INTO chat_reactions (org_id, conversation_id, message_id, user_id, emoji) VALUES ($1, $2, $3, $4, $5)',
      [org, team.id, message.id, userId, emoji],
    );
  return { org, ids, team: team.id, message, react };
}

describe('a changed message', () => {
  it('reaches each member as they alone would read it, names of people who left included', async () => {
    const w = await world(8);
    const [admin, gone, bob] = w.ids as [string, string, string];
    const external = w.ids.at(-1) as string;
    await w.react(gone, '👍');
    await w.react(bob, '👍');
    await w.react(external, '👍');
    await w.react(gone, '🎉');
    await w.react(external, '🔥');
    await q('DELETE FROM chat_conversation_members WHERE conversation_id = $1 AND user_id = $2', [
      w.team,
      gone,
    ]);
    const sent = new Map<string, WsServerEvent>();
    const deps = { db: t.db, log, hub: { send: (id: string, e: WsServerEvent) => sent.set(id, e) } };
    await tellChanged(deps as unknown as AppDeps, w.org, w.team, w.message.id, 'edit');
    expect([...sent.keys()].sort()).toEqual(w.ids.filter((id) => id !== gone).sort());
    for (const [id, event] of sent) {
      expect(event).toMatchObject({ kind: 'edit', conversationId: w.team });
      expect((event as { message: unknown }).message).toEqual(
        await messageOf(t.db, w.org, w.team, w.message.id, id),
      );
    }
    // The two kinds really differ here: the external person is not told who left.
    expect(JSON.stringify(sent.get(admin))).toContain(gone);
    expect(JSON.stringify(sent.get(external))).not.toContain(gone);
    const each = await reactionsForEach(t.db, w.org, w.message.id, w.ids);
    for (const id of w.ids)
      expect(each.get(id)).toEqual((await reactionsOf(t.db, w.org, [w.message.id], id)).get(w.message.id));
  });

  it('does not bring the old text back when a delete is told while an edit is', async () => {
    const w = await world(4);
    await w.react(w.ids[1] as string, '👍');
    const sent: Array<[string, WsServerEvent]> = [];
    const hub = { send: (id: string, e: WsServerEvent) => sent.push([id, e]) };
    const tellVia = (db: Database, kind: 'edit' | 'delete') =>
      tellChanged({ db, log, hub } as unknown as AppDeps, w.org, w.team, w.message.id, kind);
    // The delete is made and told, whole, just as the edit gets its list of members.
    let deleted = false;
    const db = t.db.withPlugin({
      transformQuery: (a) => a.node,
      transformResult: async (a) => {
        if (!deleted && Object.keys(a.result.rows[0] ?? {}).join() === 'user_id') {
          deleted = true;
          await deleteMessage(t.db, w.org, w.team, w.message.id, w.ids[0] as string);
          await tellVia(t.db, 'delete');
        }
        return a.result;
      },
    }) as Database;
    await tellVia(db, 'edit');
    expect(deleted).toBe(true);
    expect(sent).toHaveLength(8);
    for (const [, e] of sent) {
      expect(e).toMatchObject({ message: { text: '', reactions: [], deletedAt: expect.any(String) } });
      expect(JSON.stringify(e)).not.toContain('example.test');
    }
  });

  it('costs the same for five members and for twenty', async () => {
    const cost = async (members: number) => {
      const w = await world(members);
      await w.react(w.ids[1] as string, '👍');
      const { db, seen } = counted();
      let events = 0;
      const deps = { db, log, hub: { send: () => events++ } };
      await tellChanged(deps as unknown as AppDeps, w.org, w.team, w.message.id, 'edit');
      expect(events).toBe(members);
      return seen.queries;
    };
    const five = await cost(5);
    expect(await cost(20)).toBe(five);
    expect(five).toBeLessThan(15);
  });
});

describe('a push that had to wait', () => {
  const presence = { isDoNotDisturb: async () => false, doNotDisturbAmong: async () => new Set<string>() };

  it('is for a member who has not read the message, while it is there', async () => {
    const w = await world(5);
    const [author, bob, cid, dan] = w.ids as [string, string, string, string];
    const { isUnread } = chatPushReads(t.db, presence as never);
    const message = { conversationId: w.team, messageId: w.message.id, seq: w.message.seq };
    expect(await isUnread(bob, message)).toBe(true);
    await markRead(t.db, w.org, w.team, bob, w.message.seq);
    expect(await isUnread(bob, message)).toBe(false);
    await q('DELETE FROM chat_conversation_members WHERE conversation_id = $1 AND user_id = $2', [
      w.team,
      dan,
    ]);
    expect(await isUnread(dan, message)).toBe(false);
    expect(await isUnread(cid, message)).toBe(true);
    await deleteMessage(t.db, w.org, w.team, w.message.id, author);
    expect(await isUnread(cid, message)).toBe(false);
  });

  it('is for a mail still there and unread', async () => {
    const [u] = await q("INSERT INTO users (username, password_hash) VALUES ('mail-wait', 'x') RETURNING id");
    const [a] = await q(
      "INSERT INTO email_accounts (user_id, name, email_address) VALUES ($1, 'A', 'a@example.test') RETURNING id",
      [u.id],
    );
    const ids: string[] = [];
    for (const uid of [1, 2]) {
      const [m] = await q(
        "INSERT INTO messages (account_id, uid, folder, is_read) VALUES ($1, $2, 'INBOX', false) RETURNING id",
        [a.id, uid],
      );
      ids.push(m.id);
    }
    const store = new PushStore(t.db);
    await q('UPDATE messages SET is_read = true WHERE id = $1', [ids[0]]);
    expect(await store.anyUnread(ids)).toBe(true);
    expect(await store.anyUnread(ids.slice(0, 1))).toBe(false);
    await q('DELETE FROM messages WHERE id = $1', [ids[1]]);
    expect(await store.anyUnread(ids)).toBe(false);
  });
});

describe('the push of a message', () => {
  const NOW = Date.UTC(2026, 11, 17, 12, 0);

  /** The pusher as main.ts wires it, or each read made for one user alone. */
  function pusher(db: Database, way: 'together' | 'alone') {
    const hub = { isOnline: () => false, onlineUsers: () => [], onPresence: () => () => {}, send() {} };
    const presence = new ChatPresenceTracker({ db: () => db, hub, log, now: () => NOW });
    const store = new PushStore(db);
    const sent: Array<{ endpoint: string; badge: unknown }> = [];
    const reads: Omit<ReturnType<typeof chatPushReads>, 'reachable' | 'isUnread'> &
      Pick<ChatPushDeps, 'reachable'> =
      way === 'together'
        ? chatPushReads(db, presence)
        : {
            isDoNotDisturb: (id) => presence.isDoNotDisturb(id),
            rules: (id) => store.notifyRules(id),
            badge: async (id) => (await store.unreadCount(id)) + (await unreadTotalOfUser(db, id)),
            list: (id) => store.list(id),
            removeIds: (ids) => store.removeIds(ids),
          };
    const { reachable, isDoNotDisturb, rules, badge } = reads;
    return {
      sent,
      push: createChatPusher({
        log,
        env: {},
        now: () => NOW,
        attention: () => null,
        settings: (id) => settingsOf(db, id),
        ...(reachable ? { reachable } : {}),
        isDoNotDisturb,
        rules,
        badge,
        web: {
          store: reads,
          send: async (target, body) => {
            sent.push({ endpoint: target.endpoint, badge: JSON.parse(String(body)).badgeCount });
          },
        },
      }),
    };
  }
  const message = (w: Awaited<ReturnType<typeof world>>) => ({
    conversationId: w.team,
    kind: 'team' as const,
    teamName: 't',
    messageId: w.message.id,
    seq: w.message.seq,
    authorId: w.ids[0] as string,
    authorName: 'p',
    excerpt: 'x',
    mentions: w.message.mentions,
  });
  const browser = (id: string) => subscribeBrowser(t.db, id, `https://b.example/${id}`);
  const inMeeting = async (id: string) => {
    const [acc] = await q(
      "INSERT INTO caldav_accounts (user_id, name, server_url, username, password) VALUES ($1, 'a', 'https://d.example/', 'u', 'p') RETURNING id",
      [id],
    );
    const [cal] = await q(
      "INSERT INTO calendars (account_id, user_id, url, name) VALUES ($1, $2, 'https://d.example/c/', 'c') RETURNING id",
      [acc.id, id],
    );
    const ical =
      'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:m\r\nDTSTART:20261217T113000Z\r\nDTEND:20261217T123000Z\r\nSUMMARY:m\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n';
    await q(
      "INSERT INTO calendar_events (calendar_id, user_id, href, ical, range_start, range_end) VALUES ($1, $2, 'm.ics', $3, $4, $5)",
      [cal.id, id, ical, new Date(NOW - 1_800_000), new Date(NOW + 1_800_000)],
    );
  };
  const quiet = JSON.stringify({
    quietHours: { enabled: true, start: '00:00', end: '23:59', days: [0, 1, 2, 3, 4, 5, 6], timezone: 'UTC' },
  });

  it('decides and sends as one reading per member does', async () => {
    const w = await world(12);
    const [, dnd, quietNamed, quietAlone, meeting, muted, noBrowser, unread] = w.ids as string[];
    for (const id of w.ids) if (id !== noBrowser) await browser(id);
    await q("INSERT INTO chat_presence_settings (user_id, status) VALUES ($1, 'dnd')", [dnd]);
    for (const id of [quietNamed, quietAlone])
      await q('UPDATE users SET preferences = $2 WHERE id = $1', [id, quiet]);
    await q(
      "INSERT INTO chat_conversation_settings (conversation_id, user_id, notifications) VALUES ($1, $2, 'none')",
      [w.team, muted],
    );
    await inMeeting(meeting as string);
    const [box] = await q(
      "INSERT INTO email_accounts (user_id, name, email_address) VALUES ($1, 'a', $2) RETURNING id",
      [unread, `b${n}@x.test`],
    );
    await q("INSERT INTO messages (account_id, uid, folder, is_read) VALUES ($1, 1, 'INBOX', false)", [
      box.id,
    ]);

    const alone = pusher(t.db, 'alone');
    const together = pusher(t.db, 'together');
    const expected = await alone.push.notify(message(w), w.ids);
    const got = await together.push.notify(message(w), w.ids);
    const byUser = (m: Map<string, string>) => Object.fromEntries([...m].sort());
    expect(byUser(got)).toEqual(byUser(expected));
    const sorted = (s: typeof alone.sent) => [...s].sort((a, b) => (a.endpoint < b.endpoint ? -1 : 1));
    expect(sorted(together.sent)).toEqual(sorted(alone.sent));
    // And the case has every outcome in it.
    expect(
      [dnd, quietNamed, quietAlone, meeting, muted, noBrowser, unread].map((id) => got.get(id as string)),
    ).toEqual(['dnd', 'sent', 'quiet', 'dnd', 'muted', 'none', 'sent']);
    expect(together.sent.find((s) => s.endpoint.endsWith(unread as string))?.badge).toBe(2);
    const totals = await unreadTotalsOfUsers(t.db, w.ids);
    for (const id of w.ids) expect(totals.get(id) ?? 0).toBe(await unreadTotal(t.db, w.org, id));
  });

  it('keeps a calendar that cannot be read to its owner: the others in a meeting stay quiet', async () => {
    const w = await world(6);
    const [, broken, meeting, free] = w.ids as [string, string, string, string];
    for (const id of w.ids) await browser(id);
    for (const id of [broken, meeting]) await inMeeting(id);
    const db = t.db.withPlugin({
      transformQuery: (a) => a.node,
      transformResult: async (a) => {
        if (a.result.rows.some((r) => 'ical' in r && r.user_id === broken)) throw new Error('unreadable');
        return a.result;
      },
    }) as Database;
    const got = await pusher(db, 'together').push.notify(message(w), w.ids);
    expect(got.get(meeting)).toBe('dnd');
    expect(got.get(free)).toBe('sent');
    // As when each was read alone: a state that cannot be read is not do-not-disturb.
    expect(got.get(broken)).toBe('sent');
    const alone = await pusher(db, 'alone').push.notify(message(w), w.ids);
    for (const id of w.ids) expect([id, got.get(id)]).toEqual([id, alone.get(id)]);
  });

  it.each(['together', 'alone'] as const)(
    'reaches only the browsers whose sign-in still holds, read %s',
    async (way) => {
      const w = await world(9);
      const [, own, out, lost, expired, revoked, legacy, legacyOver, legacyOut] = w.ids as string[];
      const session = new Map<string, string>();
      for (const id of w.ids.slice(1)) session.set(id, await browser(id));
      const sid = (id: string | undefined) => session.get(id as string) as string;
      await new PgSessionStore(t.db).destroy(sid(out));
      // Ended with no cleaning after it: the reading alone keeps the push back.
      await q('DELETE FROM sessions WHERE id = $1', [sid(lost)]);
      await q("UPDATE sessions SET expires_at = NOW() - interval '1 second' WHERE id = $1", [sid(expired)]);
      await q('INSERT INTO user_session_epochs (user_id, epoch) VALUES ($1, 1001)', [revoked]);
      for (const [id, until] of [
        [legacy, '1 day'],
        [legacyOver, '-1 second'],
        [legacyOut, '1 day'],
      ])
        await q(
          `UPDATE push_subscription_sign_ins SET session_hash = NULL, legacy_until = NOW() + $2::interval
           WHERE subscription_id IN (SELECT id FROM push_subscriptions WHERE user_id = $1)`,
          [id, until],
        );
      await q('DELETE FROM sessions WHERE id = $1', [sid(legacyOut)]);

      const p = pusher(t.db, way);
      await p.push.notify(message(w), w.ids);
      expect(p.sent.map((s) => s.endpoint).sort()).toEqual(
        [own, legacy].map((id) => `https://b.example/${id}`).sort(),
      );
      // The ended ones are gone; the one behind the epoch waits for its own password change to move its session.
      const left = await q('SELECT user_id FROM push_subscriptions WHERE user_id = ANY($1::uuid[])', [w.ids]);
      expect(left.map((r) => r.user_id).sort()).toEqual([own, revoked, legacy].sort());
    },
  );

  it.each([false, true])(
    'costs the same for five members and for twenty (browsers: %s)',
    async (browsers) => {
      const cost = async (members: number) => {
        const w = await world(members);
        if (browsers) for (const id of w.ids) await browser(id);
        const { db, seen } = counted();
        const p = pusher(db, 'together');
        await p.push.notify(message(w), w.ids);
        expect(p.sent).toHaveLength(browsers ? members - 1 : 0);
        return seen.queries;
      };
      // Each read goes out once, or twice when the member mentioned (who skips the quiet hours) gets to it a turn
      // of the event loop before the others, which depends on the database's timing: at most 11 reads. One read per
      // member would be over twenty.
      expect(await cost(5)).toBeLessThanOrEqual(11);
      expect(await cost(20)).toBeLessThanOrEqual(11);
    },
  );
});
