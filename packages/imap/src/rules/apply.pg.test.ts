import { createDb } from '@plimail/core';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { type FakeMessage, fakeClient } from '../actions/fakeClient.ts';
import { MoveGuards } from '../actions/moveGuard.ts';
import type { WithClient } from '../actions/types.ts';
import { applyRulesToNewMessages, type RuleForwarder, type RulesDeps } from './apply.ts';
import { MAX_RUN_PATTERNS, setFallbackWorkerSourceForTests } from './regex.ts';
import { createRulesStore, RULE_BODY_MAX } from './store.ts';

const url = process.env.PLIMAIL_TEST_DATABASE_URL;
const silent = {
  debug() {},
  info() {},
  warn() {},
  error() {},
  fatal() {},
  trace() {},
  child: () => silent,
} as never;

describe.skipIf(!url)('inbox rules applied (postgres)', () => {
  const { db, pool } = createDb({ databaseUrl: url ?? 'postgres://x' }, silent);
  let userId = '';
  let accountId = '';
  let nextUid = 100;
  let server: ReturnType<typeof fakeClient>;
  let inbox: FakeMessage[];

  const moves = () => server.calls.filter((c) => c.name === 'messageMove');
  const withClient: WithClient = async (_id, fn) => fn(server.client);
  const deps = (o: Partial<RulesDeps> = {}): RulesDeps => ({ db, withClient, log: silent, ...o });

  async function message(o: { from?: string; subject?: string; messageId?: string | null } = {}) {
    const uid = ++nextUid;
    const messageId = o.messageId === undefined ? `<m${uid}@lab.test>` : o.messageId;
    const r = await pool.query(
      `INSERT INTO messages (account_id, folder, uid, message_id, from_email, from_name, subject, to_addresses, date)
       VALUES ($1, 'INBOX', $2, $3, $4, 'Someone', $5, '[{"name":"Me","email":"me@lab.test"}]', '2026-12-01T10:00:00Z')
       RETURNING id`,
      [accountId, uid, messageId, o.from ?? 'news@shop.example', o.subject ?? 'Your receipt'],
    );
    inbox.push({
      uid,
      ...(messageId ? { messageId } : {}),
      from: o.from ?? 'news@shop.example',
      subject: o.subject ?? 'Your receipt',
      date: '2026-12-01T10:00:00Z',
    });
    return r.rows[0].id as string;
  }

  async function addRule(actions: object[], o: { conditions?: object[]; priority?: number } = {}) {
    const r = await pool.query(
      `INSERT INTO inbox_rules (user_id, conditions, actions, priority) VALUES ($1, $2, $3, $4) RETURNING id`,
      [
        userId,
        JSON.stringify(o.conditions ?? [{ field: 'from', operator: 'contains', value: 'shop.example' }]),
        JSON.stringify(actions),
        o.priority ?? 0,
      ],
    );
    return r.rows[0].id as string;
  }

  const row = async (id: string) =>
    (await pool.query('SELECT folder, uid::int AS uid, is_read, category FROM messages WHERE id = $1', [id]))
      .rows[0];

  beforeAll(async () => {
    const u = await pool.query(`INSERT INTO users (username, password_hash) VALUES ($1, 'x') RETURNING id`, [
      `rules-${Date.now()}-${Math.random()}`,
    ]);
    userId = u.rows[0].id;
    const a = await pool.query(
      `INSERT INTO email_accounts (user_id, name, email_address) VALUES ($1, 'r', 'me@lab.test') RETURNING id`,
      [userId],
    );
    accountId = a.rows[0].id;
    for (const [path, use] of [
      ['INBOX', null],
      ['Receipts', null],
      ['Archive', '\\Archive'],
      ['Trash', '\\Trash'],
    ]) {
      await pool.query('INSERT INTO folders (account_id, path, name, special_use) VALUES ($1, $2, $2, $3)', [
        accountId,
        path,
        use,
      ]);
    }
  });
  beforeEach(async () => {
    await pool.query('DELETE FROM inbox_rules WHERE user_id = $1', [userId]);
    await pool.query('DELETE FROM block_list WHERE user_id = $1', [userId]);
    inbox = [];
    let destUid = 1000;
    server = fakeClient({
      capabilities: ['MOVE', 'UIDPLUS'],
      folders: { INBOX: inbox },
      onMove: (uids, dest) => ({
        path: 'INBOX',
        destination: dest,
        uidMap: new Map(uids.map((u) => [u, ++destUid])),
      }),
    });
  });
  afterAll(async () => {
    await db.destroy();
  });

  it('moves a matching message once: a second run on the same rows does nothing', async () => {
    await addRule([{ type: 'move', value: 'Receipts' }]);
    const id = await message();
    const changed = vi.fn();
    const first = await applyRulesToNewMessages(deps({ onFoldersChanged: changed }), accountId, 'INBOX', [
      { id },
    ]);
    expect(first.remaining).toEqual([]);
    expect(await row(id)).toMatchObject({ folder: 'Receipts', uid: 1001 });
    expect(changed).toHaveBeenCalledWith(accountId, ['INBOX', 'Receipts']);

    const second = await applyRulesToNewMessages(deps(), accountId, 'INBOX', [{ id }]);
    expect(moves()).toHaveLength(1);
    expect(second.remaining).toEqual([]);
    expect(await row(id)).toMatchObject({ folder: 'Receipts', uid: 1001 });
  });

  it('holds the source and destination UIDs from before the MOVE until the row is repointed (I6)', async () => {
    await addRule([{ type: 'move', value: 'Receipts' }]);
    const id = await message();
    const guards = new MoveGuards();
    const seen: Array<{ inbox: boolean; dest: boolean; row: Promise<unknown> }> = [];
    const moveGuard = {
      hold: (refs: Parameters<MoveGuards['hold']>[0]) => {
        const hold = guards.hold(refs);
        return {
          moved: hold.moved,
          release: () => {
            seen.push({
              inbox: guards.isHeld(accountId, 'INBOX', nextUid),
              dest: guards.isHeld(accountId, 'Receipts', 1001),
              row: row(id),
            });
            hold.release();
          },
        };
      },
    };
    await applyRulesToNewMessages(deps({ moveGuard }), accountId, 'INBOX', [{ id }]);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ inbox: true, dest: true });
    expect(await seen[0]?.row).toMatchObject({ folder: 'Receipts', uid: 1001 });
    expect(guards.isHeld(accountId, 'Receipts', 1001)).toBe(false);
  });

  it('two runs at the same time move the message once', async () => {
    await addRule([{ type: 'move', value: 'Receipts' }]);
    server = fakeClient({
      capabilities: ['MOVE', 'UIDPLUS'],
      folders: { INBOX: inbox },
      // Slow enough that both runs read the row before either has moved it.
      onMove: async (uids, dest) => {
        await new Promise((resolve) => setTimeout(resolve, 100));
        return { path: 'INBOX', destination: dest, uidMap: new Map(uids.map((u) => [u, u + 1000])) };
      },
    });
    const id = await message();
    const outs = await Promise.all([
      applyRulesToNewMessages(deps(), accountId, 'INBOX', [{ id }]),
      applyRulesToNewMessages(deps(), accountId, 'INBOX', [{ id }]),
    ]);
    expect(moves()).toHaveLength(1);
    // the second run says it left the row to the first, so a caller does not count it as moved by its run
    expect(outs.map((o) => [o.status, o.skipped])).toEqual([
      ['ran', []],
      ['ran', [id]],
    ]);
  });

  it('says the rules did not run when they failed before acting or in read-only mode', async () => {
    await addRule([{ type: 'move', value: 'Receipts' }]);
    const id = await message();
    const failing = db.withPlugin({
      transformQuery: () => {
        throw new Error('statement timeout');
      },
      transformResult: async (args) => args.result,
    });
    const broken = await applyRulesToNewMessages(deps({ db: failing }), accountId, 'INBOX', [{ id }]);
    expect([broken.status, broken.remaining]).toEqual(['not_run', [id]]);
    const readOnly = await applyRulesToNewMessages(deps({ readOnly: true }), accountId, 'INBOX', [{ id }]);
    expect([readOnly.status, readOnly.remaining]).toEqual(['not_run', [id]]);
    expect(moves()).toHaveLength(0);
    // nothing to do is not a failure
    await pool.query('DELETE FROM inbox_rules WHERE user_id = $1', [userId]);
    expect((await applyRulesToNewMessages(deps(), accountId, 'INBOX', [{ id }])).status).toBe('ran');
  });

  it('forwards once per (rule, message), even when the message stays in the inbox', async () => {
    await addRule([{ type: 'forward', value: 'me@elsewhere.example' }, { type: 'mark_read' }]);
    const id = await message();
    const forward = vi.fn<RuleForwarder>(async () => 'sent');
    const first = await applyRulesToNewMessages(deps({ forward }), accountId, 'INBOX', [{ id }]);
    await applyRulesToNewMessages(deps({ forward }), accountId, 'INBOX', [{ id }]);
    expect(forward).toHaveBeenCalledTimes(1);
    expect(forward.mock.calls[0]?.[0]).toMatchObject({
      accountId,
      messageRowId: id,
      recipient: 'me@elsewhere.example',
    });
    expect(first).toMatchObject({ remaining: [id], muted: [id] });
    expect(await row(id)).toMatchObject({ folder: 'INBOX', is_read: true });
    expect(
      server.calls.some((c) => c.name === 'flagsAdd' && (c.args[1] as string[]).includes('\\Seen')),
    ).toBe(true);
  });

  it('a failed forward keeps the message in place and lets a later run try again', async () => {
    await addRule([{ type: 'forward', value: 'me@elsewhere.example' }, { type: 'delete' }]);
    await addRule([{ type: 'move', value: 'Receipts' }], { priority: 1 });
    const id = await message();
    const failing = vi.fn<RuleForwarder>(async () => {
      throw new Error('smtp_disabled');
    });
    const out = await applyRulesToNewMessages(deps({ forward: failing }), accountId, 'INBOX', [{ id }]);
    expect(out.remaining).toEqual([id]);
    expect(moves()).toHaveLength(0);
    expect((await pool.query('SELECT 1 FROM inbox_rule_forwards WHERE message_id = $1', [id])).rowCount).toBe(
      0,
    );

    const ok = vi.fn<RuleForwarder>(async () => 'sent');
    await applyRulesToNewMessages(deps({ forward: ok }), accountId, 'INBOX', [{ id }]);
    expect(ok).toHaveBeenCalledTimes(1);
    expect(moves()[0]?.args[1]).toBe('Trash');
  });

  it('a forward still pending in another run keeps the message in place', async () => {
    const ruleId = await addRule([{ type: 'forward', value: 'x@elsewhere.example' }, { type: 'archive' }]);
    const id = await message();
    await pool.query('INSERT INTO inbox_rule_forwards (rule_id, message_id) VALUES ($1, $2)', [ruleId, id]);
    const forward = vi.fn<RuleForwarder>(async () => 'sent');
    const out = await applyRulesToNewMessages(deps({ forward }), accountId, 'INBOX', [{ id }]);
    expect(forward).not.toHaveBeenCalled();
    expect(out.remaining).toEqual([id]);
    expect(moves()).toHaveLength(0);
  });

  it.each([
    ['capped', 'forward_capped'],
    ['automated', 'forward_automated'],
  ] as const)(
    'forward and delete: a message not forwarded (%s) stays, and the user is told once',
    async (answer, kind) => {
      const ruleId = await addRule([{ type: 'forward', value: 'x@elsewhere.example' }, { type: 'delete' }]);
      const ids = [await message(), await message()];
      const onRuleProblem = vi.fn();
      const run = (result: 'sent' | typeof answer) =>
        applyRulesToNewMessages(
          deps({ forward: async () => result, onRuleProblem }),
          accountId,
          'INBOX',
          ids.map((id) => ({ id })),
        );
      // the rows come from the database in no order of their own
      expect((await run(answer)).remaining.toSorted()).toEqual(ids.toSorted());
      expect(moves()).toHaveLength(0);
      expect(onRuleProblem.mock.calls).toEqual([[{ accountId, ruleId, kind, detail: null }]]);
      // nothing is reserved: a later run forwards them, then files them
      expect((await run('sent')).remaining).toEqual([]);
      expect(moves()).toHaveLength(2);
    },
  );

  it('forward and delete: a message perhaps forwarded stays, is never forwarded again, and the user is told', async () => {
    const ruleId = await addRule([{ type: 'forward', value: 'x@elsewhere.example' }, { type: 'delete' }]);
    const id = await message();
    const onRuleProblem = vi.fn();
    const forward = vi.fn<RuleForwarder>(async () => 'maybe_sent');
    const run = () => applyRulesToNewMessages(deps({ forward, onRuleProblem }), accountId, 'INBOX', [{ id }]);
    expect((await run()).remaining).toEqual([id]);
    forward.mockResolvedValue('sent');
    expect((await run()).remaining).toEqual([id]);
    expect(forward).toHaveBeenCalledTimes(1);
    expect(moves()).toHaveLength(0);
    const told = (row: string) => [
      {
        accountId,
        ruleId,
        kind: 'forward_maybe_sent',
        detail: null,
        message: { id: row, subject: expect.any(String), from: expect.any(String) },
      },
    ];
    expect(onRuleProblem.mock.calls).toEqual([told(id)]);
    // another one within the hour is told too: the user has to know which mails
    const second = await message();
    forward.mockResolvedValue('maybe_sent');
    await applyRulesToNewMessages(deps({ forward, onRuleProblem }), accountId, 'INBOX', [{ id: second }]);
    expect(onRuleProblem.mock.calls).toEqual([told(id), told(second)]);
  });

  it("a forward of this mailbox's own coming back is done with: the message is filed", async () => {
    await addRule([{ type: 'forward', value: 'x@elsewhere.example' }, { type: 'delete' }]);
    const id = await message();
    await applyRulesToNewMessages(deps({ forward: async () => 'loop' }), accountId, 'INBOX', [{ id }]);
    expect(moves()).toHaveLength(1);
  });

  it('without a forward sender, a forward rule does not move the message', async () => {
    await addRule([
      { type: 'forward', value: 'x@elsewhere.example' },
      { type: 'move', value: 'Receipts' },
    ]);
    const id = await message();
    const onRuleProblem = vi.fn();
    await applyRulesToNewMessages(deps({ onRuleProblem }), accountId, 'INBOX', [{ id }]);
    expect(moves()).toHaveLength(0);
    expect(onRuleProblem).toHaveBeenCalledWith(
      expect.objectContaining({ accountId, kind: 'forward_unavailable', detail: null }),
    );
  });

  it('sends blocked senders to Trash before the rules, and never alerts for them', async () => {
    await pool.query(`INSERT INTO block_list (user_id, email_address) VALUES ($1, 'spam@bad.example')`, [
      userId,
    ]);
    await addRule([{ type: 'move', value: 'Receipts' }, { type: 'notify' }], {
      conditions: [{ field: 'subject', operator: 'contains', value: 'win' }],
    });
    const id = await message({ from: 'SPAM@bad.example', subject: 'You win' });
    const out = await applyRulesToNewMessages(deps(), accountId, 'INBOX', [{ id }]);
    expect(moves().map((c) => c.args[1])).toEqual(['Trash']);
    expect(out).toMatchObject({ remaining: [], notify: [] });
    expect((await row(id)).folder).toBe('Trash');
  });

  it('skipBlockList applies the rules only: a blocked sender is not trashed, its rule still runs', async () => {
    await pool.query(`INSERT INTO block_list (user_id, email_address) VALUES ($1, 'spam@bad.example')`, [
      userId,
    ]);
    await addRule([{ type: 'move', value: 'Receipts' }], {
      conditions: [{ field: 'subject', operator: 'contains', value: 'win' }],
    });
    const id = await message({ from: 'spam@bad.example', subject: 'You win' });
    const out = await applyRulesToNewMessages(deps(), accountId, 'INBOX', [{ id }], { skipBlockList: true });
    expect(moves().map((c) => c.args[1])).toEqual(['Receipts']);
    expect(out.plans.get(id)?.blocked).toBe(false);
    expect((await row(id)).folder).toBe('Receipts');
  });

  it('a later destination runs when the first one cannot, and notify alerts for the filed mail', async () => {
    await pool.query(
      `UPDATE folders SET special_use = NULL, name = 'Old' WHERE account_id = $1 AND path = 'Archive'`,
      [accountId],
    );
    try {
      await addRule([{ type: 'archive' }]);
      await addRule([{ type: 'move', value: 'Receipts' }, { type: 'notify' }], { priority: 1 });
      const id = await message();
      const out = await applyRulesToNewMessages(deps(), accountId, 'INBOX', [{ id }]);
      expect(moves().map((c) => c.args[1])).toEqual(['Receipts']);
      expect(out.notify).toEqual([{ id, folder: 'Receipts' }]);
    } finally {
      await pool.query(
        `UPDATE folders SET special_use = '\\Archive', name = 'Archive' WHERE account_id = $1 AND path = 'Archive'`,
        [accountId],
      );
    }
  });

  it('refuses to move a message the server holds under another Message-ID', async () => {
    await addRule([{ type: 'delete' }]);
    const id = await message();
    const held = inbox[inbox.length - 1];
    if (held) held.messageId = '<someone-else@lab.test>';
    const out = await applyRulesToNewMessages(deps(), accountId, 'INBOX', [{ id }]);
    expect(moves()).toHaveLength(0);
    expect(out.remaining).toEqual([id]);
    expect((await row(id)).folder).toBe('INBOX');
  });

  it('stores the category without moving the message', async () => {
    await addRule([{ type: 'set_category', value: 'newsletter' }, { type: 'star' }]);
    const id = await message();
    const out = await applyRulesToNewMessages(deps(), accountId, 'INBOX', [{ id }]);
    expect(out).toMatchObject({ remaining: [id], muted: [] });
    expect((await row(id)).category).toBe('newsletter');
  });

  it('read-only mode evaluates and changes nothing', async () => {
    await addRule([
      { type: 'forward', value: 'x@elsewhere.example' },
      { type: 'mark_read' },
      { type: 'delete' },
    ]);
    const id = await message();
    const forward = vi.fn<RuleForwarder>(async () => 'sent');
    const out = await applyRulesToNewMessages(deps({ readOnly: true, forward }), accountId, 'INBOX', [
      { id },
    ]);
    expect(out.plans.get(id)?.destinations).toEqual([{ kind: 'trash', ruleId: expect.any(String) }]);
    expect(out.remaining).toEqual([id]);
    expect(server.calls).toEqual([]);
    expect(forward).not.toHaveBeenCalled();
    expect(await row(id)).toMatchObject({ folder: 'INBOX', is_read: false });
  });

  it('skips a stored rule whose regex is unsafe, with one warning per rule, and never runs the pattern', async () => {
    const pattern = '(a+)+\\1';
    const ruleId = await addRule([{ type: 'move', value: 'Receipts' }], {
      conditions: [
        { field: 'body', operator: 'regex', value: pattern },
        { field: 'from', operator: 'contains', value: 'shop.example' },
      ],
    });
    await pool.query(`UPDATE inbox_rules SET condition_logic = 'OR' WHERE id = $1`, [ruleId]);
    const warn = vi.fn();
    const onRuleProblem = vi.fn();
    for (let i = 0; i < 2; i++) {
      const id = await message();
      await pool.query('UPDATE messages SET body_text = $2 WHERE id = $1', [id, `${'a'.repeat(50_000)}!`]);
      const started = Date.now();
      const out = await applyRulesToNewMessages(
        deps({ log: { ...(silent as object), warn } as never, onRuleProblem }),
        accountId,
        'INBOX',
        [{ id }],
      );
      expect(Date.now() - started).toBeLessThan(2_000);
      expect(out.remaining).toEqual([id]);
      expect(await row(id)).toMatchObject({ folder: 'INBOX' });
    }
    expect(moves()).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      { accountId, ruleId, pattern, reason: 'backtracking' },
      'inbox rules: rule skipped, its regex is unsafe',
    );
    expect(onRuleProblem.mock.calls).toEqual([
      [{ accountId, ruleId, kind: 'unsafe_regex', detail: pattern }],
    ]);
  });

  it('a fallback pattern that misses its deadline does not match, says so once, and stays enabled', async () => {
    const pattern = '(.*)\\1x';
    const ruleId = await addRule([{ type: 'move', value: 'Receipts' }], {
      conditions: [{ field: 'body', operator: 'regex', value: pattern }],
    });
    const warn = vi.fn();
    for (let i = 0; i < 2; i++) {
      const id = await message();
      await pool.query('UPDATE messages SET body_text = $2 WHERE id = $1', [id, 'a'.repeat(4_096)]);
      const out = await applyRulesToNewMessages(
        deps({ log: { ...(silent as object), warn } as never }),
        accountId,
        'INBOX',
        [{ id }],
      );
      expect(out.remaining).toEqual([id]);
    }
    expect(moves()).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      { accountId, ruleId, pattern, reason: 'timed_out' },
      'inbox rules: regex condition cut short, it did not match',
    );
  });

  // The words the fallback worker shares: the id of its last answer, and whether it listens. The word between them,
  // an answer's result, also takes STUCK here.
  const [ANSWERED, LISTENING, STUCK] = [0, 2, 3];

  it('a cut at the deadline costs no other message its fallback match, however slow the worker starts', async () => {
    // Simulated time, so a loaded host changes nothing: a start takes 300 ms (112 to 221 ms were measured), an
    // answer none, and a match runs out of time only once its worker says it is stuck.
    setFallbackWorkerSourceForTests(
      (real) => `{
        const { parentPort, workerData } = require('node:worker_threads');
        parentPort.on('message', ({ input }) => {
          if (!input.startsWith('aaaa')) return;
          Atomics.store(new Int32Array(workerData), 1, ${STUCK});
          for (;;) {}
        });
      }
      ${real}`,
    );
    let clock = 0;
    const realWait = Atomics.wait;
    const now = vi.spyOn(performance, 'now').mockImplementation(() => clock);
    const wait = vi.spyOn(Atomics, 'wait').mockImplementation(((
      state: Int32Array,
      index: number,
      from: number,
      left: number,
    ) => {
      if (index === LISTENING) clock += 300;
      for (;;) {
        const seen = realWait(state, index, from, 10);
        if (seen !== 'timed-out') return seen;
        if (index === ANSWERED && Atomics.load(state, 1) === STUCK) {
          clock += left;
          return seen;
        }
      }
    }) as typeof Atomics.wait);
    try {
      const pattern = '(.*)\\1x';
      const ruleId = await addRule([{ type: 'move', value: 'Receipts' }], {
        conditions: [{ field: 'body', operator: 'regex', value: pattern }],
      });
      const ids: string[] = [];
      for (const body of ['a'.repeat(4_096), 'hello x', 'xx', 'one x', 'two x']) {
        const id = await message();
        await pool.query('UPDATE messages SET body_text = $2 WHERE id = $1', [id, body]);
        ids.push(id);
      }
      const warn = vi.fn();
      const out = await applyRulesToNewMessages(
        deps({ log: { ...(silent as object), warn } as never }),
        accountId,
        'INBOX',
        ids.map((id) => ({ id })),
      );
      expect(out.remaining).toEqual([ids[0]]);
      expect(moves()).toHaveLength(4);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith(
        { accountId, ruleId, pattern, reason: 'timed_out' },
        'inbox rules: regex condition cut short, it did not match',
      );
    } finally {
      now.mockRestore();
      wait.mockRestore();
      setFallbackWorkerSourceForTests(null);
    }
  });

  it('lets the rest of the process run between two messages', async () => {
    await addRule([{ type: 'star' }], {
      conditions: [{ field: 'subject', operator: 'regex', value: '^never \\d+$' }],
    });
    const order: string[] = [];
    const rows = [];
    for (let i = 0; i < 3; i++) {
      const id = await message();
      const headers = {
        get 'x-probe'() {
          order.push('plan');
          if (order.length === 1) setImmediate(() => order.push('tick'));
          return '';
        },
      };
      rows.push({ id, headers });
    }
    await applyRulesToNewMessages(deps(), accountId, 'INBOX', rows);
    expect(order.slice(0, 3)).toEqual(['plan', 'tick', 'plan']);
  });

  it('prepares at most MAX_RUN_PATTERNS distinct patterns a run, in rule order, and says so once', async () => {
    for (let i = 0; i < MAX_RUN_PATTERNS; i++) {
      await addRule([{ type: 'star' }], {
        conditions: [{ field: 'subject', operator: 'regex', value: `^never-${i}$` }],
        priority: i,
      });
    }
    const last = await addRule([{ type: 'move', value: 'Receipts' }], {
      conditions: [{ field: 'from', operator: 'regex', value: 'shop\\.example' }],
      priority: MAX_RUN_PATTERNS,
    });
    const warn = vi.fn();
    const id = await message();
    await applyRulesToNewMessages(
      deps({ log: { ...(silent as object), warn } as never }),
      accountId,
      'INBOX',
      [{ id }],
    );
    expect(moves()).toEqual([]);
    expect(warn).toHaveBeenCalledWith(
      { accountId, ruleId: last, pattern: 'shop\\.example', reason: 'too_many' },
      'inbox rules: rule skipped, too many regex patterns',
    );
  });

  it('reads at most RULE_BODY_MAX characters of a body', async () => {
    const id = await message();
    await pool.query('UPDATE messages SET body_text = $2 WHERE id = $1', [
      id,
      'b'.repeat(RULE_BODY_MAX + 5_000),
    ]);
    const [got] = await createRulesStore(db).candidates(accountId, 'INBOX', [id], true);
    expect(got?.message.bodyText).toHaveLength(RULE_BODY_MAX);
  });

  it('only runs on INBOX', async () => {
    await addRule([{ type: 'delete' }]);
    const id = await message();
    await applyRulesToNewMessages(deps(), accountId, 'Receipts', [{ id }]);
    expect(server.calls).toEqual([]);
  });
});
