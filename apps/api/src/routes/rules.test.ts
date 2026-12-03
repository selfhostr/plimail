import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { addAccount, createRulesKit, type RulesKit } from '../rules/testKit.ts';
import { loginCookie } from '../testing.ts';
import { RUN_BATCH } from './rules.ts';

let kit: RulesKit;
let accountId: string;
beforeAll(async () => {
  kit = await createRulesKit();
  accountId = await addAccount(kit.pg.db, kit.userId);
});
afterAll(() => kit.pg.close());
beforeEach(async () => {
  await kit.pg.db.deleteFrom('inbox_rules').execute();
  await kit.pg.db.deleteFrom('block_list').execute();
  await kit.pg.db.deleteFrom('messages').execute();
  await kit.pg.db.deleteFrom('folders').execute();
  kit.runner.applied.length = 0;
  kit.runner.moves.clear();
  kit.runner.failFor = null;
  kit.runner.gate = null;
  kit.runner.busy.clear();
  vi.restoreAllMocks();
});

const call = (path: string, init: RequestInit = {}, cookie = kit.cookie) =>
  kit.app.request(path, {
    ...init,
    headers: { cookie, 'content-type': 'application/json', 'x-requested-with': 'test', ...init.headers },
  });
const send = (method: string, path: string, body?: unknown, cookie?: string) =>
  call(path, { method, body: body === undefined ? undefined : JSON.stringify(body) }, cookie);

const rule = (over: Record<string, unknown> = {}) => ({
  name: 'News',
  accountId: null,
  conditionLogic: 'AND',
  conditions: [{ field: 'subject', operator: 'contains', value: 'weekly' }],
  actions: [{ type: 'archive' }],
  enabled: true,
  stopProcessing: false,
  ...over,
});
const createRule = async (over: Record<string, unknown> = {}) => {
  const res = await send('POST', '/api/rules', rule(over));
  expect(res.status).toBe(201);
  return (await res.json()) as { id: string; priority: number; actions: unknown[] };
};

async function addMessage(values: Record<string, unknown> = {}): Promise<string> {
  const row = await kit.pg.db
    .insertInto('messages')
    .values({
      account_id: accountId,
      folder: 'INBOX',
      uid: Math.floor(Math.random() * 1e9),
      ...values,
    } as never)
    .returning('id')
    .executeTakeFirstOrThrow();
  return row.id;
}

describe('forwarding to a new address (re-authentication)', () => {
  const forward = (value: string) => rule({ actions: [{ type: 'forward', value }] });
  const events = () =>
    kit.pg.db
      .selectFrom('auth_events')
      .select('event_type')
      .where('user_id', '=', kit.userId)
      .where('event_type', '=', 'mail_forward_added')
      .execute();

  test('asks for the password on create and update for a new target only, and logs it', async () => {
    const before = (await events()).length;
    const refused = await send('POST', '/api/rules', forward('out@else.example'));
    expect(refused.status).toBe(403);
    expect(((await refused.json()) as { code: string }).code).toBe('reauth_required');
    expect(await (await call('/api/rules')).json()).toEqual([]);
    const wrong = await send('POST', '/api/rules', { ...forward('out@else.example'), currentPassword: 'x' });
    expect(((await wrong.json()) as { code: string }).code).toBe('wrong_password');
    const made = await send('POST', '/api/rules', {
      ...forward('out@else.example'),
      currentPassword: 'ann password',
    });
    expect(made.status).toBe(201);
    const { id } = (await made.json()) as { id: string };
    for (let i = 0; i < 50 && (await events()).length <= before; i++)
      await new Promise((r) => setTimeout(r, 20));
    expect((await events()).length).toBe(before + 1);
    // the password counts as a re-authentication of this session for 10 minutes: another session from here on
    const stale = await loginCookie(kit.deps, { userId: kit.userId });
    // the same target again (another rule, an update, with a tag) needs nothing; a new one does
    expect((await send('POST', '/api/rules', forward('OUT+x@else.example'), stale)).status).toBe(201);
    expect(
      (await send('PUT', `/api/rules/${id}`, { ...forward('out@else.example'), enabled: false }, stale))
        .status,
    ).toBe(200);
    expect((await send('PUT', `/api/rules/${id}`, forward('new@else.example'), stale)).status).toBe(403);
    // a sign-in of the last minutes is enough
    const fresh = await loginCookie(kit.deps, { userId: kit.userId, reauthAt: Date.now() });
    expect((await send('PUT', `/api/rules/${id}`, forward('new@else.example'), fresh)).status).toBe(200);
  });
});

describe('without a session', () => {
  test('every route answers 401', async () => {
    for (const [method, path] of [
      ['GET', '/api/rules'],
      ['POST', '/api/rules/run'],
      ['GET', '/api/block-list'],
    ] as const) {
      const res = await kit.app.request(path, { method, headers: { 'x-requested-with': 'test' } });
      expect(res.status, path).toBe(401);
    }
  });
});

describe('rules CRUD', () => {
  test('reads the scalar fields as the old backend did, whatever their type', async () => {
    const odd = await createRule({ name: 123, enabled: 'false', stopProcessing: 1, conditionLogic: 7 });
    expect(odd).toMatchObject({
      name: '123',
      enabled: true,
      stop_processing: true,
      condition_logic: 'AND',
    });
    const off = await createRule({ name: null, enabled: false, stopProcessing: 'yes' });
    expect(off).toMatchObject({ name: '', enabled: false, stop_processing: true });
    const put = await send(
      'PUT',
      `/api/rules/${odd.id}`,
      rule({ name: false, enabled: 0, stopProcessing: 0 }),
    );
    expect(put.status).toBe(200);
    expect(await put.json()).toMatchObject({ name: '', enabled: true, stop_processing: false });
  });

  test('refuses a name over 255 characters with its own message', async () => {
    for (const [method, path] of [
      ['POST', '/api/rules'],
      ['PUT', '/api/rules/00000000-0000-4000-8000-000000000000'],
    ] as const) {
      const res = await send(method, path, rule({ name: 'x'.repeat(256) }));
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: 'A rule name may be at most 255 characters' });
    }
    expect((await send('POST', '/api/rules', rule({ name: 'x'.repeat(255) }))).status).toBe(201);
  });

  test('creates rules last, lists them in order, and keeps the stored shape', async () => {
    expect(await (await call('/api/rules')).json()).toEqual([]);
    const a = await createRule({ name: 'A' });
    const b = await createRule({
      // a new forward target: the password (specs/api/rules.md#forwarding-to-a-new-address)
      currentPassword: 'ann password',
      name: 'B',
      conditionLogic: 'or',
      enabled: undefined,
      stopProcessing: true,
      actions: [
        { type: 'forward', value: '  fwd@example.org ' },
        { type: 'forward', value: 'second@example.org' },
        null,
        { type: 'archive' },
        { type: 'delete' },
      ],
    });
    expect([a.priority, b.priority]).toEqual([0, 1]);
    expect(b).toMatchObject({
      condition_logic: 'AND',
      enabled: true,
      stop_processing: true,
      account_id: null,
      actions: [{ type: 'forward', value: 'fwd@example.org' }, { type: 'archive' }],
    });
    const listed = (await (await call('/api/rules')).json()) as Array<{ name: string }>;
    expect(listed.map((r) => r.name)).toEqual(['A', 'B']);
    // Another user sees none of them.
    expect(await (await call('/api/rules', {}, kit.other.cookie)).json()).toEqual([]);
  });

  test.each([
    [
      { conditions: [{ field: 'subject', operator: 'contains', value: '  ' }] },
      'Condition value cannot be empty',
    ],
    [{ conditions: [null] }, 'Each condition must have a valid field'],
    [{ conditions: [{ field: 'header', value: 'x' }] }, 'Header name is required for header conditions'],
    [
      { conditions: [{ field: 'read_status', value: 'maybe' }] },
      'Read status condition must be "read" or "unread"',
    ],
    [
      { conditions: [{ field: 'subject', operator: 'regex', value: '(a+)+' }] },
      'Regex pattern is invalid or too complex (possible catastrophic backtracking)',
    ],
    [
      { actions: [{ type: 'set_category', value: 'spam' }] },
      'Set category action requires one of: primary, newsletter, promotion, automated, social',
    ],
    [
      { actions: [{ type: 'forward', value: 'a@b.c, d@e.f' }] },
      'Forward action requires one valid email address',
    ],
    [{ conditions: 'x' }, 'conditions and actions must be arrays'],
  ])('refuses %j', async (over, error) => {
    const res = await send('POST', '/api/rules', rule(over));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error });
  });

  test('checks the account and the move folder; a rule for every account drops its move', async () => {
    let res = await send('POST', '/api/rules', rule({ accountId: kit.other.accountId }));
    expect(res.status).toBe(403);
    res = await send('POST', '/api/rules', rule({ accountId: 'not-a-uuid' }));
    expect(res.status).toBe(403);
    // No folder rows yet: any path is accepted.
    await createRule({ accountId, actions: [{ type: 'move', value: ' Lists ' }] });
    await kit.pg.db
      .insertInto('folders')
      .values({ account_id: accountId, name: 'Archive', path: 'Archive' })
      .execute();
    res = await send('POST', '/api/rules', rule({ accountId, actions: [{ type: 'move', value: 'Lists' }] }));
    expect(await res.json()).toEqual({ error: 'Move destination folder not found for this account' });
    const ok = await createRule({ accountId, actions: [{ type: 'move', value: 'Archive' }] });
    expect(ok.actions).toEqual([{ type: 'move', value: 'Archive' }]);
    const all = await createRule({ actions: [{ type: 'move', value: 'Archive' }, { type: 'star' }] });
    expect(all.actions).toEqual([{ type: 'star' }]);
  });

  test('a rule with too many conditions is a clear 400', async () => {
    const conditions = Array.from({ length: 21 }, () => ({
      field: 'subject',
      operator: 'contains',
      value: 'x',
    }));
    const res = await send('POST', '/api/rules', rule({ conditions }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'A rule may have at most 20 conditions' });
  });

  test('update replaces the fields and keeps the priority; foreign or bad ids are 404', async () => {
    await createRule({ name: 'first' });
    const r = await createRule({ name: 'second' });
    const res = await send('PUT', `/api/rules/${r.id}`, rule({ name: undefined, enabled: false }));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ id: r.id, name: '', enabled: false, priority: 1 });
    expect((await send('PUT', `/api/rules/${r.id}`, rule(), kit.other.cookie)).status).toBe(404);
    expect((await send('PUT', '/api/rules/nope', rule())).status).toBe(404);
  });

  test('delete', async () => {
    const r = await createRule();
    expect((await send('DELETE', `/api/rules/${r.id}`, undefined, kit.other.cookie)).status).toBe(404);
    expect((await send('DELETE', '/api/rules/nope')).status).toBe(404);
    const res = await send('DELETE', `/api/rules/${r.id}`);
    expect(await res.json()).toEqual({ ok: true });
    expect((await send('DELETE', `/api/rules/${r.id}`)).status).toBe(404);
  });

  test('reorder sets each priority to its index, all or nothing', async () => {
    const a = await createRule({ name: 'a' });
    const b = await createRule({ name: 'b' });
    const c = await createRule({ name: 'c' });
    const foreign = (await (await send('POST', '/api/rules', rule(), kit.other.cookie)).json()) as {
      id: string;
    };
    expect((await send('PATCH', '/api/rules/reorder', { ids: [c.id, foreign.id] })).status).toBe(403);
    expect((await send('PATCH', '/api/rules/reorder', { ids: [c.id, c.id] })).status).toBe(403);
    expect((await send('PATCH', '/api/rules/reorder', { ids: 'x' })).status).toBe(400);
    expect((await send('PATCH', '/api/rules/reorder', { ids: [c.id, a.id, b.id] })).status).toBe(200);
    const listed = (await (await call('/api/rules')).json()) as Array<{ name: string; priority: number }>;
    expect(listed.map((r) => [r.name, r.priority])).toEqual([
      ['c', 0],
      ['a', 1],
      ['b', 2],
    ]);
    await kit.pg.db.deleteFrom('inbox_rules').where('id', '=', foreign.id).execute();
  });
});

describe('regex pattern cap', () => {
  const regexRule = (from: number, n: number, over: Record<string, unknown> = {}) =>
    rule({
      conditions: Array.from({ length: n }, (_, i) => ({
        field: 'subject',
        operator: 'regex',
        value: `^p${from + i}$`,
      })),
      ...over,
    });
  const CAP_ERROR = { error: 'A user may have at most 100 regex conditions across enabled rules' };
  const fill = async () => {
    for (let k = 0; k < 5; k++) {
      expect((await send('POST', '/api/rules', regexRule(k * 20, 20))).status).toBe(201);
    }
  };

  test('refuses a create that passes 100 distinct patterns, counts identical ones once', async () => {
    await fill();
    const over = await send('POST', '/api/rules', regexRule(100, 1));
    expect(over.status).toBe(400);
    expect(await over.json()).toEqual(CAP_ERROR);
    expect((await send('POST', '/api/rules', regexRule(0, 20))).status).toBe(201);
    expect((await send('POST', '/api/rules', regexRule(100, 1, { enabled: false }))).status).toBe(201);
  });

  test('refuses an update or an enabling that passes the cap; disabling and deleting stay allowed', async () => {
    await fill();
    const off = await createRule(regexRule(100, 1, { enabled: false }) as never);
    const grow = await send('PUT', `/api/rules/${off.id}`, regexRule(100, 1));
    expect(grow.status).toBe(400);
    expect(await grow.json()).toEqual(CAP_ERROR);
    const first = (await (await call('/api/rules')).json()) as Array<{ id: string }>;
    const edit = await send('PUT', `/api/rules/${first[0]?.id}`, regexRule(500, 20));
    expect(edit.status).toBe(200);
    expect((await send('PUT', `/api/rules/${off.id}`, regexRule(100, 1))).status).toBe(400);
    expect(
      (await send('PUT', `/api/rules/${first[1]?.id}`, regexRule(20, 20, { enabled: false }))).status,
    ).toBe(200);
    expect((await send('PUT', `/api/rules/${off.id}`, regexRule(100, 1))).status).toBe(200);
    expect((await send('DELETE', `/api/rules/${first[2]?.id}`)).status).toBe(200);
  });
});

describe('rules.run', () => {
  const completion = (spy: { mock: { calls: unknown[][] } }) =>
    vi.waitFor(() => {
      const call = spy.mock.calls.find(([, e]) => (e as { type: string }).type === 'rules_run_complete');
      if (!call) throw new Error('no rules_run_complete yet');
      return call;
    });

  test('202, then every INBOX row in batches through the engine, then the totals to the user', async () => {
    const spy = vi.spyOn(kit.deps.hub, 'send');
    const second = await addAccount(kit.pg.db, kit.userId, 'second@example.org');
    await createRule({ accountId });
    const ids: string[] = [];
    for (let i = 0; i < RUN_BATCH + 2; i++) ids.push(await addMessage());
    await addMessage({ folder: 'Archive' });
    await addMessage({ is_deleted: true });
    kit.runner.moves.add(ids[0] as string);
    kit.runner.moves.add(ids[RUN_BATCH + 1] as string);

    const res = await send('POST', '/api/rules/run', {});
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ ok: true, started: true });
    const [userId, event] = await completion(spy);
    expect(userId).toBe(kit.userId);
    expect(event).toEqual({ type: 'rules_run_complete', ok: true, processed: RUN_BATCH + 2, matched: 2 });
    // The account without rules was skipped; two batches for the other.
    expect(kit.runner.applied.map((a) => [a.accountId, a.rowIds.length])).toEqual([
      [accountId, RUN_BATCH],
      [accountId, 2],
    ]);
    expect(new Set(kit.runner.applied.flatMap((a) => a.rowIds))).toEqual(new Set(ids));
    // "Run now" applies the rules only, as the old backend: the block list is for new mail.
    expect(kit.runner.applied.map((a) => a.options)).toEqual([
      { skipBlockList: true },
      { skipBlockList: true },
    ]);
    await kit.pg.db.deleteFrom('email_accounts').where('id', '=', second).execute();
  });

  test('one run per user at a time; a failing account does not stop the others', async () => {
    const spy = vi.spyOn(kit.deps.hub, 'send');
    await createRule();
    await addMessage();
    let release = () => {};
    kit.runner.gate = new Promise((r) => {
      release = r;
    });
    expect((await send('POST', '/api/rules/run', { accountId })).status).toBe(202);
    const again = await send('POST', '/api/rules/run', {});
    expect(again.status).toBe(409);
    expect(await again.json()).toEqual({ error: 'Rules are already running' });
    kit.runner.failFor = accountId;
    release();
    const [, event] = await completion(spy);
    // a failed account is reported, never read as "nothing matched"
    expect(event).toEqual({ type: 'rules_run_complete', ok: false });
    await vi.waitFor(async () => expect((await send('POST', '/api/rules/run', {})).status).toBe(202));
    // That last run goes on in the background: wait for its event, or it lands on the next test's spy
    await vi.waitFor(() =>
      expect(
        spy.mock.calls.filter(([, e]) => (e as { type: string }).type === 'rules_run_complete'),
      ).toHaveLength(2),
    );
  });

  test('rows another run is handling count neither as looked at nor as matched', async () => {
    const spy = vi.spyOn(kit.deps.hub, 'send');
    await createRule();
    const busy = await addMessage();
    const moved = await addMessage();
    await addMessage();
    kit.runner.busy.add(busy);
    kit.runner.moves.add(moved);
    expect((await send('POST', '/api/rules/run', { accountId })).status).toBe(202);
    const [, event] = await completion(spy);
    expect(event).toEqual({ type: 'rules_run_complete', ok: true, processed: 2, matched: 1 });
  });

  test("someone else's account is 404", async () => {
    const res = await send('POST', '/api/rules/run', { accountId: kit.other.accountId });
    expect(res.status).toBe(404);
    expect((await send('POST', '/api/rules/run', { accountId: 'x' })).status).toBe(404);
  });

  test('without an engine: 503 rules_unavailable, the lists still work', async () => {
    const bare = await createRulesKit(false);
    try {
      const res = await bare.app.request('/api/rules/run', {
        method: 'POST',
        headers: { cookie: bare.cookie, 'content-type': 'application/json', 'x-requested-with': 'test' },
        body: '{}',
      });
      expect(res.status).toBe(503);
      expect(await res.json()).toMatchObject({ code: 'rules_unavailable' });
      const listed = await bare.app.request('/api/rules', { headers: { cookie: bare.cookie } });
      expect(await listed.json()).toEqual([]);
      // The catastrophic-backtracking guard holds without the engine too (a backreference cannot run on the
      // linear engine, so its nested quantifier is refused).
      const saved = await bare.app.request('/api/rules', {
        method: 'POST',
        headers: { cookie: bare.cookie, 'content-type': 'application/json', 'x-requested-with': 'test' },
        body: JSON.stringify(
          rule({ conditions: [{ field: 'subject', operator: 'regex', value: '(a+)+\\1' }] }),
        ),
      });
      expect(saved.status).toBe(400);
      expect(await saved.json()).toEqual({
        error: 'Regex pattern is invalid or too complex (possible catastrophic backtracking)',
      });
    } finally {
      await bare.pg.close();
    }
  });
});

describe('rules.test', () => {
  test('a draft, a saved rule or every enabled rule, with the block list; nothing is applied', async () => {
    const id = await addMessage({
      subject: 'Weekly digest',
      from_email: 'News@example.org',
      to_addresses: JSON.stringify([{ address: 'ann@example.org', name: 'Ann' }]),
    });
    const saved = await createRule({ actions: [{ type: 'set_category', value: 'newsletter' }] });
    await createRule({ enabled: false, actions: [{ type: 'archive' }] });
    await send('POST', '/api/block-list', { emailAddress: 'news@example.org' });

    let res = await send('POST', '/api/rules/test', { messageId: id });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      messageId: id,
      blocked: true,
      matched: [saved.id],
      forwards: [],
      markRead: false,
      star: false,
      category: 'newsletter',
      notify: false,
      destinations: [],
    });

    res = await send('POST', '/api/rules/test', {
      messageId: id,
      rule: {
        conditions: [{ field: 'subject', operator: 'contains', value: 'digest' }],
        actions: [{ type: 'move', value: 'Lists' }],
      },
    });
    expect(await res.json()).toMatchObject({
      matched: ['draft'],
      destinations: [{ kind: 'move', folder: 'Lists' }],
    });

    res = await send('POST', '/api/rules/test', { messageId: id, rule: { conditions: [{}], actions: [] } });
    expect(res.status).toBe(400);
    expect((await send('POST', '/api/rules/test', { messageId: id, ruleId: 'nope' })).status).toBe(404);
    expect(kit.runner.applied).toEqual([]);
  });

  test("someone else's message is 404", async () => {
    const id = await addMessage();
    const res = await send('POST', '/api/rules/test', { messageId: id }, kit.other.cookie);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'Message not found' });
  });
});

describe('rules.setSenderCategory', () => {
  test('a sender rule goes last and recategorizes that sender only; a second call updates it', async () => {
    await createRule();
    const id = await addMessage({ from_email: ' Ann@Shop.example ' });
    const same = await addMessage({ from_email: 'ann@shop.example' });
    const otherSender = await addMessage({ from_email: 'bob@shop.example' });
    const res = await send('POST', '/api/rules/sender-category', {
      messageId: id,
      scope: 'sender',
      category: 'promotion',
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ruleId: string };
    expect(body).toMatchObject({
      ok: true,
      created: true,
      scope: 'sender',
      value: 'ann@shop.example',
      updated: 2,
    });
    const row = await kit.pg.db
      .selectFrom('inbox_rules')
      .selectAll()
      .where('id', '=', body.ruleId)
      .executeTakeFirstOrThrow();
    expect(row).toMatchObject({ priority: 1, account_id: null, name: 'ann@shop.example → promotion' });
    const cats = await kit.pg.db.selectFrom('messages').select(['id', 'category']).execute();
    expect(Object.fromEntries(cats.map((c) => [c.id, c.category]))).toEqual({
      [id]: 'promotion',
      [same]: 'promotion',
      [otherSender]: null,
    });

    const again = await (
      await send('POST', '/api/rules/sender-category', {
        messageId: id,
        scope: 'sender',
        category: 'social',
        name: 'Ann',
      })
    ).json();
    expect(again).toMatchObject({ ruleId: body.ruleId, created: false, category: 'social' });
  });

  test('a domain rule goes first and leaves senders with their own rule alone', async () => {
    await createRule();
    const ann = await addMessage({ from_email: 'ann@shop.example' });
    const bob = await addMessage({ from_email: 'bob@shop.example' });
    await send('POST', '/api/rules/sender-category', { messageId: ann, scope: 'sender', category: 'social' });
    const res = (await (
      await send('POST', '/api/rules/sender-category', {
        messageId: bob,
        scope: 'domain',
        category: 'promotion',
      })
    ).json()) as { ruleId: string };
    expect(res).toMatchObject({ value: '@shop.example', updated: 1 });
    const row = await kit.pg.db
      .selectFrom('inbox_rules')
      .select('priority')
      .where('id', '=', res.ruleId)
      .executeTakeFirstOrThrow();
    expect(row.priority).toBe(-1);
  });

  test('refusals', async () => {
    const noAddress = await addMessage({ from_email: 'nobody' });
    const cases: Array<[unknown, number]> = [
      [{ messageId: 'x', scope: 'sender', category: 'social' }, 400],
      [{ messageId: noAddress, scope: 'all', category: 'social' }, 400],
      [{ messageId: noAddress, scope: 'sender', category: 'spam' }, 400],
      [{ messageId: '00000000-0000-4000-8000-000000000000', scope: 'sender', category: 'social' }, 404],
      [{ messageId: noAddress, scope: 'sender', category: 'social' }, 422],
    ];
    for (const [body, status] of cases) {
      expect((await send('POST', '/api/rules/sender-category', body)).status, JSON.stringify(body)).toBe(
        status,
      );
    }
    // A missing field answers its own message; a non-string name is ignored.
    const msg = async (body: unknown) => (await send('POST', '/api/rules/sender-category', body)).json();
    expect(await msg({ messageId: noAddress, category: 'social' })).toEqual({
      error: 'scope must be sender or domain',
    });
    expect(await msg({ messageId: noAddress, scope: 'domain' })).toEqual({ error: 'Invalid category' });
    expect(
      (
        await send('POST', '/api/rules/sender-category', {
          messageId: noAddress,
          scope: 'sender',
          category: 'social',
          name: 5,
        })
      ).status,
    ).toBe(422);
  });
});

describe('block list', () => {
  test('adds trimmed and lower-cased, answers the existing row on a repeat, lists newest first', async () => {
    const first = await send('POST', '/api/block-list', { emailAddress: '  Spam@Example.COM ' });
    expect(first.status).toBe(201);
    const row = (await first.json()) as { id: string };
    expect(row).toMatchObject({ user_id: kit.userId, email_address: 'spam@example.com' });
    const repeat = await send('POST', '/api/block-list', { emailAddress: 'spam@example.com' });
    expect(repeat.status).toBe(201);
    expect(((await repeat.json()) as { id: string }).id).toBe(row.id);
    await new Promise((r) => setTimeout(r, 5));
    await send('POST', '/api/block-list', { emailAddress: 'later@example.com' });
    const listed = (await (await call('/api/block-list')).json()) as Array<{ email_address: string }>;
    expect(listed.map((e) => e.email_address)).toEqual(['later@example.com', 'spam@example.com']);
    expect(await (await call('/api/block-list', {}, kit.other.cookie)).json()).toEqual([]);
  });

  test('refuses a blank or missing address', async () => {
    for (const body of [
      {},
      { emailAddress: '  ' },
      { emailAddress: 3 },
      { emailAddress: `${'a'.repeat(500)}@x` },
    ]) {
      const res = await send('POST', '/api/block-list', body);
      expect(res.status).toBe(400);
    }
  });

  test('remove', async () => {
    const row = (await (await send('POST', '/api/block-list', { emailAddress: 'x@example.com' })).json()) as {
      id: string;
    };
    expect((await send('DELETE', `/api/block-list/${row.id}`, undefined, kit.other.cookie)).status).toBe(404);
    expect((await send('DELETE', '/api/block-list/nope')).status).toBe(404);
    expect(await (await send('DELETE', `/api/block-list/${row.id}`)).json()).toEqual({ ok: true });
    expect(await (await call('/api/block-list')).json()).toEqual([]);
  });
});
