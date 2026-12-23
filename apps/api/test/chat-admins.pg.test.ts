// The organisation admins are in every team and closed voice room (specs/api/chat.md#organisation-admins), on a real
// PostgreSQL (several sessions): someone becoming an admin while teams and rooms are made, changed and deleted, and
// the start that puts the admins in what was made before. Skipped unless PLIMAIL_TEST_DATABASE_URL is set.
import type pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { createRoomRow, deleteRoomRow, roomRecord, updateRoomRow } from '../src/chat/rooms.ts';
import {
  adminCreateOrg,
  adminSetMember,
  createTeam,
  deleteTeam,
  insertMessage,
  updateTeam,
} from '../src/chat/store.ts';
import { applyMigrations } from '../src/migrations.ts';
import { createTestDb, type TestDb, testDatabaseUrl } from '../src/testing/db.ts';

const url = testDatabaseUrl();
const t: TestDb = url ? await createTestDb() : ({} as TestDb);
let n = 0;
afterAll(() => t.close?.());

const rows = async (text: string, values: unknown[] = []) => (await t.pool.query(text, values)).rows;
const user = async (name: string): Promise<string> =>
  (await rows('INSERT INTO users (username) VALUES ($1) RETURNING id', [`${name}-${++n}`]))[0].id;

/** An org: `boss` its admin, `ann` a member, `x` a member who becomes an admin. */
async function world() {
  const org = (await adminCreateOrg(t.db, `Org ${++n}`)).id;
  const [boss, ann, x] = [await user('boss'), await user('ann'), await user('x')];
  await adminSetMember(t.db, org, boss, 'admin');
  await adminSetMember(t.db, org, ann, 'member');
  await adminSetMember(t.db, org, x, 'member');
  const team = (await createTeam(t.db, org, ann, 'Team', [])).id;
  const roomId = await createRoomRow(t.db, org, ann, {
    name: 'Room',
    access: 'members',
    memberIds: [],
    limit: null,
  });
  return { org, boss, ann, x, team, roomId };
}
type World = Awaited<ReturnType<typeof world>>;

/** The teams and closed rooms of the org an admin of it is not in. */
const missing = (org: string) =>
  rows(
    `SELECT c.name FROM chat_conversations c JOIN chat_org_members m ON m.org_id = c.org_id AND m.role = 'admin'
      WHERE c.org_id = $1 AND c.kind = 'team' AND NOT EXISTS (SELECT 1 FROM chat_conversation_members i
        WHERE i.conversation_id = c.id AND i.user_id = m.user_id)
     UNION ALL
     SELECT r.name FROM chat_rooms r JOIN chat_org_members m ON m.org_id = r.org_id AND m.role = 'admin'
      WHERE r.org_id = $1 AND r.access <> 'org' AND NOT EXISTS (SELECT 1 FROM chat_room_members i
        WHERE i.room_id = r.id AND i.user_id = m.user_id)`,
    [org],
  );

const waiting = async (count: number) => {
  for (let i = 0; i < 400; i++) {
    const [r] = await rows(
      "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'",
    );
    if (r.n >= count) return;
    await new Promise((done) => setTimeout(done, 10));
  }
  throw new Error(`nobody waits: ${count} expected`);
};

/** Holds what `lock` locks while `first` runs into it, then starts `second`, then lets go of it. */
async function interleave(
  lock: [string, unknown[]],
  first: () => Promise<unknown>,
  second: () => Promise<unknown>,
): Promise<unknown[]> {
  const holder = await (t.pool as unknown as pg.Pool).connect();
  try {
    await holder.query('BEGIN');
    await holder.query(...lock);
    const a = first();
    a.catch(() => {});
    await waiting(1);
    const b = second();
    b.catch(() => {});
    await waiting(2);
    await holder.query('COMMIT');
    return (await Promise.allSettled([a, b])).map((r) => (r.status === 'rejected' ? r.reason : null));
  } finally {
    holder.release();
  }
}

const promote = (w: World) => adminSetMember(t.db, w.org, w.x, 'admin');
const room = async (w: World) => {
  const r = await roomRecord(t.db, w.boss, w.roomId);
  if (!r) throw new Error('no room');
  return r;
};

describe.runIf(url)('someone becoming an organisation admin at the same moment', () => {
  it('is in a team or a room being made, whichever comes first', async () => {
    const makes: Array<(w: World) => Promise<unknown>> = [
      (w) => createTeam(t.db, w.org, w.ann, 'Late', []),
      (w) =>
        createRoomRow(t.db, w.org, w.ann, { name: 'Late', access: 'hidden', memberIds: [], limit: null }),
    ];
    for (const make of makes) {
      // The promotion first, stopped at the team it enters; what is made then sees them as an admin.
      let w = await world();
      const team: [string, unknown[]] = [
        'SELECT 1 FROM chat_conversations WHERE id = $1 FOR UPDATE',
        [w.team],
      ];
      expect(
        await interleave(
          team,
          () => promote(w),
          () => make(w),
        ),
      ).toEqual([null, null]);
      expect(await missing(w.org)).toEqual([]);
      // The making first, stopped at the people it holds; the promotion then finds what was made.
      w = await world();
      const boss: [string, unknown[]] = [
        'SELECT 1 FROM chat_org_people WHERE user_id = $1 FOR UPDATE',
        [w.boss],
      ];
      expect(
        await interleave(
          boss,
          () => make(w),
          () => promote(w),
        ),
      ).toEqual([null, null]);
      expect(await missing(w.org)).toEqual([]);
      expect(
        await rows('SELECT 1 FROM chat_org_members WHERE user_id = $1 AND role = $2', [w.x, 'admin']),
      ).toHaveLength(1);
    }
  });

  it('passes over a team and a room deleted meanwhile', async () => {
    for (const [table, id, remove] of [
      ['chat_conversations', 'team', (w: World) => deleteTeam(t.db, w.org, w.team)],
      ['chat_rooms', 'roomId', (w: World) => deleteRoomRow(t.db, w.org, w.roomId)],
    ] as const) {
      const w = await world();
      const row: [string, unknown[]] = [`SELECT 1 FROM ${table} WHERE id = $1 FOR UPDATE`, [w[id]]];
      expect(
        await interleave(
          row,
          () => remove(w),
          () => promote(w),
        ),
      ).toEqual([null, null]);
      expect(await rows(`SELECT 1 FROM ${table} WHERE id = $1`, [w[id]])).toEqual([]);
      expect(await missing(w.org)).toEqual([]);
    }
  });

  it('never deadlocks with the writes of the others, and is in everything at the end', async () => {
    const w = await world();
    const errors: unknown[] = [];
    const loop = async (step: (i: number) => Promise<unknown>) => {
      for (let i = 0; i < 40; i++) await step(i).catch((err) => errors.push(err));
    };
    const all = [w.boss, w.ann, w.x];
    const said = {
      authorId: w.ann,
      authorName: 'ann',
      webhookId: null,
      text: 'hi',
      card: null,
      mentions: [],
    };
    await Promise.all([
      loop((i) => adminSetMember(t.db, w.org, w.x, i % 2 ? 'member' : 'admin')),
      loop((i) => updateTeam(t.db, w.org, w.team, { name: `Team ${i}`, memberIds: all })),
      loop(async (i) =>
        updateRoomRow(t.db, await room(w), i % 2 ? { access: 'org' } : { access: 'members' }),
      ),
      loop(() => insertMessage(t.db, w.org, w.team, said)),
      loop(async (i) => {
        const { id } = await createTeam(t.db, w.org, w.ann, `Made ${i}`, []);
        if (i % 2) await deleteTeam(t.db, w.org, id);
      }),
      loop(async (i) => {
        const id = await createRoomRow(t.db, w.org, w.ann, {
          name: `Made ${i}`,
          access: 'members',
          memberIds: [],
          limit: null,
        });
        await deleteRoomRow(t.db, w.org, id);
      }),
    ]);
    expect(errors).toEqual([]);
    await promote(w);
    expect(await missing(w.org)).toEqual([]);
  });
});

describe.runIf(url)('a start on what was made before the rule', () => {
  it('puts the admins in, all read, beside a team being deleted, and changes nothing the second time', async () => {
    const w = await world();
    const said = {
      authorId: w.ann,
      authorName: 'ann',
      webhookId: null,
      text: 'hi',
      card: null,
      mentions: [w.boss],
    };
    const gone = (await createTeam(t.db, w.org, w.ann, 'Gone', [])).id;
    for (let i = 0; i < 5; i++) await insertMessage(t.db, w.org, w.team, said);
    await rows('DELETE FROM chat_conversation_members WHERE user_id = $1', [w.boss]);
    await rows('DELETE FROM chat_room_members WHERE user_id = $1', [w.boss]);
    expect(await missing(w.org)).toHaveLength(3);
    const row: [string, unknown[]] = ['SELECT 1 FROM chat_conversations WHERE id = $1 FOR UPDATE', [gone]];
    expect(
      await interleave(
        row,
        () => deleteTeam(t.db, w.org, gone),
        () => applyMigrations(t.db),
      ),
    ).toEqual([null, null]);
    expect(await missing(w.org)).toEqual([]);
    const marks = () =>
      rows(
        `SELECT m.user_id, m.joined_at, m.last_read_seq,
          (SELECT count(*)::int FROM chat_messages x WHERE x.conversation_id = m.conversation_id AND x.seq > m.last_read_seq) AS unread
         FROM chat_conversation_members m WHERE m.org_id = $1 ORDER BY m.user_id`,
        [w.org],
      );
    const first = await marks();
    expect(first.find((m) => m.user_id === w.boss)?.unread).toBe(0);
    await applyMigrations(t.db);
    expect(await marks()).toEqual(first);
  });
});
