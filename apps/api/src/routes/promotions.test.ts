// The Promotions folder over its routes, the real schema and the fake engine, which holds the mail: each case that moves
// mail counts it on the server and in the database. specs/api/promotions.md.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { MailRuntime } from '../mail/context.ts';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { createTestApp, createTestDeps, loginCookie, type TestDeps } from '../testing.ts';
import { mailRoutes } from './mail.ts';
import { registerPromotionRoutes } from './promotions.ts';

const XRW = { 'X-Requested-With': 'Plimail', 'content-type': 'application/json' };
let t: TestDb;
let deps: TestDeps;
let runtime: MailRuntime;
let app: ReturnType<typeof createTestApp>['app'];
let userId = '';
let cookie = '';
let otherCookie = '';
let accountId = '';
let n = 0;

const q = async (text: string, values: unknown[] = []) => (await t.pool.query(text, values)).rows;
const call = async (method: string, path: string, body?: unknown, as = cookie) => {
  const res = await app.request(path, {
    method,
    headers: { cookie: as, ...XRW },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as any };
};

async function addUser(): Promise<string> {
  const [row] = await q('INSERT INTO users (username) VALUES ($1) RETURNING id', [`p${++n}`]);
  deps.users.add(row.id);
  return row.id;
}
async function addAccount(owner: string, o: { host?: string; protocol?: string } = {}): Promise<string> {
  const [row] = await q(
    `INSERT INTO email_accounts (user_id, name, email_address, imap_host, protocol) VALUES ($1, 'Work', $2, $3, $4) RETURNING id`,
    [owner, `w${++n}@example.org`, o.host ?? 'mail.example.org', o.protocol ?? 'imap'],
  );
  await q(`INSERT INTO folders (account_id, name, path, delimiter) VALUES ($1, 'INBOX', 'INBOX', '/')`, [
    row.id,
  ]);
  deps.engine.addFolder(row.id, 'INBOX');
  return row.id;
}
async function mail(
  o: {
    account?: string;
    folder?: string;
    subject?: string;
    from?: string;
    days?: number;
    messageId?: string;
  } = {},
): Promise<string> {
  const account = o.account ?? accountId;
  const folder = o.folder ?? 'INBOX';
  const messageId = o.messageId ?? `<m${++n}@shop.example>`;
  const uid = deps.engine.seed(account, folder, { messageId });
  const [row] = await q(
    `INSERT INTO messages (account_id, uid, folder, message_id, subject, from_email, date, is_bulk)
     VALUES ($1, $2, $3, $4, $5, $6, now() - make_interval(days => $7::int), true) RETURNING id`,
    [
      account,
      uid,
      folder,
      messageId,
      o.subject ?? 'Soldes : -50 %',
      o.from ?? 'news@shop.example',
      o.days ?? 1,
    ],
  );
  return row.id;
}
const count = (folder: string, account = accountId) => deps.engine.messages(account, folder).length;
const rowsIn = async (folder: string, account = accountId) =>
  (await q('SELECT id FROM messages WHERE account_id = $1 AND folder = $2', [account, folder])).length;
const setMode = (mode: string, account = accountId, as = cookie) =>
  call('PUT', `/api/promotions/accounts/${account}`, { mode }, as);
const stateOf = async (account = accountId) =>
  (await call('GET', '/api/promotions')).body.accounts.find((a: any) => a.accountId === account);
const places = async () =>
  (await call('GET', '/api/promotions/senders')).body.senders.map((s: any) => [s.address, s.place]);

beforeAll(async () => {
  t = await createTestDb();
});
afterAll(() => t.close());
beforeEach(async () => {
  deps = createTestDeps({}, t.db);
  deps.engine.useDatabase(t.db);
  runtime = new MailRuntime();
  app = createTestApp(deps, { routes: [registerPromotionRoutes(runtime), mailRoutes(runtime)] }).app;
  userId = await addUser();
  cookie = await loginCookie(deps, { userId });
  otherCookie = await loginCookie(deps, { userId: await addUser() });
  accountId = await addAccount(userId);
});

describe('turning it on and off', () => {
  it('is off for everybody, and says why an account cannot have it', async () => {
    const gmail = await addAccount(userId, { host: 'imap.gmail.com' });
    const jmap = await addAccount(userId, { protocol: 'jmap' });
    expect(await stateOf()).toEqual({
      accountId,
      mode: 'off',
      available: true,
      reason: null,
      folder: null,
      folderMissing: false,
      unread: 0,
      total: 0,
      filed: 0,
      trial: 0,
    });
    expect(await stateOf(gmail)).toMatchObject({ available: false, reason: 'gmail' });
    expect(await stateOf(jmap)).toMatchObject({ available: false, reason: 'jmap' });
    expect(await setMode('on', gmail)).toMatchObject({ status: 409, body: { code: 'gmail' } });
    expect((await setMode('on', jmap)).status).toBe(400);
  });

  it('says so in read-only mode', async () => {
    process.env.IMAP_READ_ONLY = '1';
    try {
      expect(await stateOf()).toMatchObject({ available: false, reason: 'read_only' });
      expect(await setMode('on')).toMatchObject({ status: 409, body: { code: 'read_only' } });
    } finally {
      delete process.env.IMAP_READ_ONLY;
    }
  });

  it('creates the folder once, uses the one that is there, and follows a rename and a delete', async () => {
    expect((await setMode('on')).body.account).toMatchObject({ mode: 'on', folder: 'Promotions' });
    await setMode('off');
    await setMode('on');
    expect(deps.engine.calls.filter((c) => c.method === 'createFolder')).toHaveLength(1);
    const renamed = await call('POST', '/api/mail/folders/rename', {
      accountId,
      oldPath: 'Promotions',
      newName: 'Pub',
    });
    expect(renamed.status).toBe(200);
    expect(await stateOf()).toMatchObject({ mode: 'on', folder: 'Pub' });

    const second = await addAccount(userId);
    await q(
      `INSERT INTO folders (account_id, name, path, delimiter) VALUES ($1, 'PROMOTIONS', 'INBOX.PROMOTIONS', '.')`,
      [second],
    );
    await q(`INSERT INTO folder_sync_exclusions (account_id, path) VALUES ($1, 'INBOX.PROMOTIONS')`, [
      second,
    ]);
    expect((await setMode('on', second)).body.account).toMatchObject({
      folder: 'INBOX.PROMOTIONS',
      folderMissing: false,
    });
  });

  it('refuses a server without MOVE, and changes nothing when the server is not reached', async () => {
    deps.engine.promotions.canMove = false;
    expect(await setMode('on')).toMatchObject({ status: 409, body: { code: 'no_move' } });
    deps.engine.promotions.canMove = true;
    deps.engine.failNext('createFolder');
    expect(await setMode('on')).toMatchObject({ status: 502, body: { code: 'unreachable' } });
    expect(await stateOf()).toMatchObject({ mode: 'off', folder: null });
  });

  it('says when the folder is gone', async () => {
    await setMode('on');
    await q(`DELETE FROM folders WHERE account_id = $1 AND path = 'Promotions'`, [accountId]);
    expect(await stateOf()).toMatchObject({ mode: 'on', folderMissing: true });
    expect(await call('POST', `/api/promotions/accounts/${accountId}/recent`)).toMatchObject({
      status: 409,
      body: { code: 'no_folder' },
    });
  });
});

describe('the mail of the last 30 days', () => {
  const recent = () => call('GET', `/api/promotions/accounts/${accountId}/recent`);
  const fileAll = () => call('POST', `/api/promotions/accounts/${accountId}/recent`);

  it('counts first and moves nothing, then files, keeps what has a file, and puts everything back', async () => {
    const advert = await mail();
    await mail({ subject: 'Votre facture', from: 'other@shop.example' });
    await mail({ days: 40 });
    const pdf = await mail({ days: 3 });
    expect((await recent()).body).toMatchObject({
      days: 30,
      count: 2,
      messages: [{ id: advert, reason: 'subject' }, { id: pdf }],
    });
    expect(count('INBOX')).toBe(4);
    expect(await fileAll()).toMatchObject({ status: 409, body: { code: 'off' } });

    await setMode('on');
    const [{ uid }] = await q('SELECT uid::int AS uid FROM messages WHERE id = $1', [pdf]);
    deps.engine.promotions.unfit.add(uid);
    expect((await fileAll()).body).toEqual({ moved: 1, kept: 1, remaining: 0 });
    expect([count('INBOX'), count('Promotions'), await rowsIn('INBOX'), await rowsIn('Promotions')]).toEqual([
      3, 1, 3, 1,
    ]);
    expect((await fileAll()).body).toEqual({ moved: 0, kept: 0, remaining: 0 });
    expect(await stateOf()).toMatchObject({ filed: 1 });

    await setMode('off');
    const back = `/api/promotions/accounts/${accountId}/put-back`;
    expect((await call('POST', back)).body).toEqual({ moved: 1, failed: 0, remaining: 0 });
    expect([count('INBOX'), count('Promotions'), await rowsIn('INBOX')]).toEqual([4, 0, 4]);
    await setMode('on');
    // back in the inbox by choice: not offered again
    expect((await recent()).body.count).toBe(0);
  });

  it('leaves the mail when the move fails, and offers it again', async () => {
    await mail();
    await setMode('on');
    deps.engine.failNext('move', new Error('connection lost'));
    expect((await fileAll()).body).toEqual({ moved: 0, kept: 0, remaining: 1 });
    expect([count('INBOX'), await rowsIn('INBOX')]).toEqual([1, 1]);
    deps.engine.failNext('promotionEvidence');
    expect(await fileAll()).toMatchObject({ status: 502, body: { code: 'unreachable' } });
    expect((await fileAll()).body).toEqual({ moved: 1, kept: 0, remaining: 0 });
  });

  it('two requests at once file each mail once', async () => {
    for (let i = 0; i < 6; i++) await mail();
    await setMode('on');
    const res = await Promise.all([fileAll(), fileAll(), fileAll()]);
    expect(res.reduce((sum, r) => sum + r.body.moved, 0)).toBe(6);
    expect([count('INBOX'), count('Promotions'), await rowsIn('Promotions')]).toEqual([0, 6, 6]);
  });

  it('puts back only what Plimail filed', async () => {
    await setMode('on');
    await mail({ folder: 'Promotions' });
    await mail();
    await fileAll();
    expect(count('Promotions')).toBe(2);
    await call('POST', `/api/promotions/accounts/${accountId}/put-back`);
    expect([count('Promotions'), count('INBOX')]).toEqual([1, 1]);
  });
});

describe('corrections', () => {
  it('« not a promotion » brings the mail back and keeps the sender, and « undo » takes both back', async () => {
    await setMode('on');
    const id = await mail({ folder: 'Promotions', from: 'News@Shop.example' });
    const res = await call('POST', `/api/promotions/messages/${id}/not-promotion`);
    expect(res).toEqual({
      status: 200,
      body: { id, folder: 'INBOX', moved: true, sender: { address: 'news@shop.example', place: 'inbox' } },
    });
    expect([count('INBOX'), count('Promotions')]).toEqual([1, 0]);
    expect((await call('GET', `/api/promotions/accounts/${accountId}/recent`)).body.count).toBe(0);
    const undo = await call('POST', `/api/promotions/messages/${id}/not-promotion/undo`, { refile: true });
    expect(undo.body).toEqual({
      id,
      folder: 'Promotions',
      moved: true,
      sender: { address: 'news@shop.example', place: null },
    });
    expect([count('INBOX'), count('Promotions'), await rowsIn('Promotions')]).toEqual([0, 1, 1]);
    expect(await places()).toEqual([]);
    expect(
      (await call('POST', `/api/promotions/messages/${id}/not-promotion/undo`, { refile: true })).body.moved,
    ).toBe(false);
  });

  it('gives the sender back the place it had', async () => {
    await setMode('on');
    await q(
      `INSERT INTO promotion_senders (user_id, address, place) VALUES ($1, 'news@shop.example', 'promotions')`,
      [userId],
    );
    const id = await mail({ folder: 'Promotions' });
    await call('POST', `/api/promotions/messages/${id}/not-promotion`);
    expect(await places()).toEqual([['news@shop.example', 'inbox']]);
    await call('POST', `/api/promotions/messages/${id}/not-promotion/undo`, { refile: false });
    expect(await places()).toEqual([['news@shop.example', 'promotions']]);
    expect((await call('DELETE', '/api/promotions/senders/news%40shop.example')).status).toBe(200);
    expect((await call('DELETE', '/api/promotions/senders/news%40shop.example')).status).toBe(404);
  });

  it('changes nothing about the sender when the mail does not move, and refuses a mail filed elsewhere', async () => {
    await setMode('on');
    const id = await mail({ folder: 'Promotions' });
    deps.engine.failNext('move');
    expect((await call('POST', `/api/promotions/messages/${id}/not-promotion`)).status).toBe(502);
    expect(await places()).toEqual([]);
    expect([count('Promotions'), await rowsIn('Promotions')]).toEqual([1, 1]);
    const other = await mail({ folder: 'Shops' });
    expect(await call('POST', `/api/promotions/messages/${other}/not-promotion`)).toMatchObject({
      status: 409,
      body: { code: 'not_filed' },
    });
  });

  it('learns a sender from the person’s own move to the folder, and never files a mail brought back', async () => {
    const id = await mail({ subject: 'Bonjour', messageId: '<hand@x>' });
    await setMode('on');
    await call('POST', '/api/mail/messages/bulk-move', { ids: [id], folder: 'Promotions' });
    expect(await places()).toEqual([['news@shop.example', 'promotions']]);
    const [moved] = await q(`SELECT id FROM messages WHERE account_id = $1 AND message_id = '<hand@x>'`, [
      accountId,
    ]);
    await call('POST', '/api/mail/messages/bulk-move', { ids: [moved.id], folder: 'INBOX' });
    expect(
      await q(`SELECT state FROM promotion_moves WHERE message_id = '<hand@x>' AND account_id = $1`, [
        accountId,
      ]),
    ).toEqual([{ state: 'returned' }]);
    expect((await call('GET', `/api/promotions/accounts/${accountId}/recent`)).body.count).toBe(0);
  });

  it('learns nothing while it is off', async () => {
    await q(
      `INSERT INTO folders (account_id, name, path, delimiter) VALUES ($1, 'Promotions', 'Promotions', '/')`,
      [accountId],
    );
    const id = await mail();
    await call('POST', '/api/mail/messages/bulk-move', { ids: [id], folder: 'Promotions' });
    expect(await places()).toEqual([]);
  });
});

describe('trial mode', () => {
  it('shows what would have been filed, to its owner, and forgets it when left', async () => {
    await setMode('trial');
    const id = await mail({ messageId: '<trial@x>' });
    await q(`INSERT INTO promotion_moves (account_id, message_id, state) VALUES ($1, '<trial@x>', 'trial')`, [
      accountId,
    ]);
    const path = `/api/promotions/accounts/${accountId}/trial`;
    expect((await call('GET', path)).body).toMatchObject({
      count: 1,
      messages: [{ id, subject: 'Soldes : -50 %' }],
    });
    expect((await call('GET', path, undefined, otherCookie)).status).toBe(404);
    expect(await stateOf()).toMatchObject({ mode: 'trial', folder: null, trial: 1 });
    await call('POST', `/api/promotions/messages/${id}/not-promotion`);
    expect((await call('GET', path)).body.count).toBe(0);
    await setMode('off');
    expect(await q('SELECT 1 FROM promotion_moves WHERE account_id = $1', [accountId])).toEqual([]);
    expect(count('INBOX')).toBe(1);
  });
});

describe('a folder the mail provider sorts into', () => {
  const addFolder = (path: string, total: number, account = accountId, delimiter = '/') =>
    q(
      `INSERT INTO folders (account_id, name, path, delimiter, total_count, unread_count) VALUES ($1, $2, $3, $4, $5, $5)`,
      [account, path.split(delimiter).at(-1), path, delimiter, total],
    );

  it('is told with its counts while Plimail does not sort, and nothing moves', async () => {
    await addFolder('Promotions', 1);
    await mail({ folder: 'Promotions' });
    expect((await call('GET', '/api/promotions')).body).toMatchObject({
      // The entry the installed apps know is as before.
      unread: 0,
      total: 0,
      accounts: [{ mode: 'off', folder: 'Promotions', unread: 1, total: 1, filed: 0 }],
    });
    expect(deps.engine.calls.filter((c) => c.method === 'move' || c.method === 'createFolder')).toEqual([]);
  });

  it('takes a folder under INBOX, not one deeper, left out of the sync, or of a special use', async () => {
    await addFolder('Work/Promotions', 1);
    const second = await addAccount(userId);
    await addFolder('Promotions', 1, second);
    await q(`INSERT INTO folder_sync_exclusions (account_id, path) VALUES ($1, 'Promotions')`, [second]);
    const third = await addAccount(userId);
    await addFolder('Promotions', 1, third);
    await q(`UPDATE folders SET special_use = '\\Junk' WHERE account_id = $1 AND path = 'Promotions'`, [
      third,
    ]);
    for (const account of [accountId, second, third])
      expect(await stateOf(account)).toMatchObject({ folder: null });
    const fourth = await addAccount(userId);
    await addFolder('INBOX.PROMOTIONS', 1, fourth, '.');
    expect(await stateOf(fourth)).toMatchObject({ folder: 'INBOX.PROMOTIONS', total: 1 });
  });

  it('« not a promotion » brings the mail back and promises nothing about the sender', async () => {
    await addFolder('Promotions', 1);
    const id = await mail({ folder: 'Promotions' });
    expect(await call('POST', `/api/promotions/messages/${id}/not-promotion`)).toEqual({
      status: 200,
      body: { id, folder: 'INBOX', moved: true, sender: null },
    });
    expect([count('INBOX'), count('Promotions'), await places()]).toEqual([1, 0, []]);
    const undo = await call('POST', `/api/promotions/messages/${id}/not-promotion/undo`, { refile: true });
    expect(undo.body).toEqual({ id, folder: 'Promotions', moved: true, sender: null });
    expect([count('INBOX'), count('Promotions')]).toEqual([0, 1]);
    // Not counted as filed by Plimail: nothing to put back.
    expect(await stateOf()).toMatchObject({ filed: 0 });
  });
});

describe('the view of all accounts', () => {
  it('joins the folders that are on, whatever their path, and never another person’s', async () => {
    const second = await addAccount(userId);
    await q(
      `INSERT INTO folders (account_id, name, path, delimiter) VALUES ($1, 'Promotions', 'INBOX.Promotions', '.')`,
      [second],
    );
    await setMode('on');
    await setMode('on', second);
    const a = await mail({ folder: 'Promotions' });
    const b = await mail({ account: second, folder: 'INBOX.Promotions' });
    await mail();
    await q(`UPDATE folders SET unread_count = 1, total_count = 1 WHERE path LIKE '%Promotions'`);
    for (const query of ['', '&threaded=true', '&conversations=true']) {
      const { body } = await call('GET', `/api/mail/messages?folder=Promotions${query}`);
      expect([query, body.messages.map((m: any) => m.id).sort()]).toEqual([query, [a, b].sort()]);
      expect(body.total).toBe(2);
    }
    expect((await call('GET', '/api/promotions')).body).toMatchObject({ unread: 2, total: 2 });
    expect(
      (await call('GET', '/api/mail/messages?folder=Promotions', undefined, otherCookie)).body.messages,
    ).toEqual([]);
    await setMode('off', second);
    expect(
      (await call('GET', '/api/mail/messages?folder=Promotions')).body.messages.map((m: any) => m.id),
    ).toEqual([a]);
  });

  it('answers 404 for the account and the message of another person', async () => {
    await setMode('on');
    const id = await mail({ folder: 'Promotions' });
    expect((await setMode('off', accountId, otherCookie)).status).toBe(404);
    for (const [method, path] of [
      ['GET', `/api/promotions/accounts/${accountId}/recent`],
      ['POST', `/api/promotions/accounts/${accountId}/recent`],
      ['POST', `/api/promotions/accounts/${accountId}/put-back`],
      ['POST', `/api/promotions/messages/${id}/not-promotion`],
    ] as const)
      expect((await call(method, path, method === 'POST' ? {} : undefined, otherCookie)).status).toBe(404);
    expect(count('Promotions')).toBe(1);
    expect(await stateOf()).toMatchObject({ mode: 'on' });
  });
});
