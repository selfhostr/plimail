// What a change in a large conversation costs, and who gets what: a fixed number of queries whatever the members,
// and for each member exactly what a reading made for them alone gives.
import type { WsServerEvent } from '@plimail/contract';
import type { Database } from '@plimail/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AppDeps } from '../env.ts';
import { tellChanged } from '../routes/chat.ts';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { reactionsForEach, reactionsOf } from './reactions.ts';
import { createTeam, insertMessage, messageOf } from './store.ts';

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
