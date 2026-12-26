// The Newsletters page on real rows (specs/api/mail-newsletters.md): PostgreSQL, the fake engine for IMAP and a fake
// network. Runs only when PLIMAIL_TEST_DATABASE_URL is set.
import { sql } from 'kysely';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { MailRuntime } from '../src/mail/context.ts';
import { type FakeNet, fakeOutbound } from '../src/mail/fakeOutbound.ts';
import { mailRoutes } from '../src/routes/mail.ts';
import { createTestDb, type TestDb, testDatabaseUrl } from '../src/testing/db.ts';
import { createTestApp, createTestDeps, loginCookie, type TestDeps } from '../src/testing.ts';

const url = testDatabaseUrl();
const testDb: TestDb = url ? await createTestDb() : ({} as TestDb);
const DKIM = 'DKIM-Signature: v=1; d=list.example; h=from:list-unsubscribe:list-unsubscribe-post; b=x';
const POST = 'List-Unsubscribe=One-Click';
const ago = (days: number) => new Date(Date.now() - days * 86_400_000);

type Row = Record<string, unknown>;
type Sender = Row & { address: string; lastMessageId: string; accountId: string };

describe.skipIf(!url)('newsletters (postgres)', () => {
  const { db, pool, close } = testDb;
  let deps: TestDeps;
  let runtime: MailRuntime;
  let net: FakeNet;
  let app: ReturnType<typeof createTestApp>['app'];
  let n = 0;
  let me: { id: string; cookie: string; acc: string };

  const q = async (text: string, values: unknown[] = []) => (await pool.query(text, values)).rows as Row[];

  async function person() {
    const [u] = await q(`INSERT INTO users (username, password_hash) VALUES ($1, 'x') RETURNING id`, [
      `news-${Date.now()}-${++n}`,
    ]);
    const id = u?.id as string;
    deps.users.add(id);
    const [a] = await q(
      `INSERT INTO email_accounts (user_id, name, email_address) VALUES ($1, 'Perso', $2) RETURNING id`,
      [id, `me-${++n}@example.org`],
    );
    const acc = a?.id as string;
    for (const [path, use] of [
      ['INBOX', null],
      ['Archive', '\\Archive'],
      ['Trash', '\\Trash'],
      ['Junk', '\\Junk'],
    ]) {
      await q(
        `INSERT INTO folders (account_id, name, path, delimiter, special_use) VALUES ($1, $2, $2, '/', $3)`,
        [acc, path, use],
      );
      deps.engine.addFolder(acc, path as string);
    }
    return { id, acc, cookie: await loginCookie(deps, { userId: id }) };
  }

  /** One newsletter mail; `headers` are what the mail server answers for it. */
  async function mail(from: string, fields: Row = {}, headers = DKIM, who = me) {
    const folder = (fields.folder as string) ?? 'INBOX';
    const messageId = `n${++n}@example.org`;
    const uid = deps.engine.seed(who.acc, folder, { messageId, headers });
    const row: Row = {
      account_id: who.acc,
      folder,
      uid,
      message_id: messageId,
      from_name: from.split('@')[0],
      from_email: from,
      to_addresses: JSON.stringify([{ name: '', email: 'alias@example.org' }]),
      date: ago(1),
      list_unsubscribe: '<https://list.example/u>',
      list_id: '',
      list_post: '',
      ...fields,
    };
    const cols = Object.keys(row);
    const [r] = await q(
      `INSERT INTO messages (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id`,
      Object.values(row),
    );
    return r?.id as string;
  }

  const call = async (method: string, path: string, who = me) => {
    const res = await app.request(path, {
      method,
      headers: { cookie: who.cookie, 'X-Requested-With': 'Plimail' },
    });
    const data = (await res.json()) as Row;
    await runtime.idle();
    return { status: res.status, data };
  };
  const list = async (who = me) => (await call('GET', '/api/mail/newsletters', who)).data.senders as Sender[];
  const sender = async (address: string) => (await list()).find((s) => s.address === address) as Sender;
  const leave = (id: string, extra = '') => call('POST', `/api/mail/messages/${id}/unsubscribe${extra}`);
  const idsOf = async (address: string, to: string, who = me, accountId = me.acc) =>
    call('GET', `/api/mail/newsletters/messages?accountId=${accountId}&address=${address}&to=${to}`, who);

  beforeEach(async () => {
    deps = createTestDeps();
    deps.db = db;
    runtime = new MailRuntime();
    net = fakeOutbound();
    ({ app } = createTestApp(deps, { routes: [mailRoutes(runtime, net.outbound)] }));
    me = await person();
  });

  afterAll(async () => {
    await close();
  });

  it('gives one line per sender, without Junk, Trash, old mail, discussion lists or another person', async () => {
    const other = await person();
    await mail('news@shop.example', { is_read: true, date: ago(2) });
    const last = await mail('News@Shop.example', { folder: 'Archive' });
    await mail('news@shop.example', { folder: 'Trash' });
    await mail('news@shop.example', { folder: 'Junk' });
    await mail('news@shop.example', { date: ago(91) });
    await mail('news@shop.example', { list_unsubscribe: null });
    // The same mail under two labels counts once.
    await mail('twice@shop.example', { message_id: 'same@x' });
    await mail('twice@shop.example', { message_id: 'same@x', folder: 'Archive' });
    await mail('spam@bad.example', { folder: 'Junk' });
    await mail('binned@shop.example', { folder: 'Trash' });
    await mail('poster@talk.example', { list_post: '<mailto:talk@talk.example>' });
    await mail('announce@shop.example', { list_post: 'NO' });
    await mail('theirs@shop.example', {}, DKIM, other);

    const senders = await list();
    expect(senders.map((s) => s.address).sort()).toEqual([
      'announce@shop.example',
      'news@shop.example',
      'twice@shop.example',
    ]);
    expect(await sender('news@shop.example')).toMatchObject({
      count: 2,
      read: 1,
      lastMessageId: last,
      method: 'page',
      site: 'list.example',
      recipients: ['alias@example.org'],
      state: null,
      blocked: false,
    });
    expect((await sender('twice@shop.example')).count).toBe(1);
    expect((await list(other)).map((s) => s.address)).toEqual(['theirs@shop.example']);
    // Nothing was asked of anybody.
    expect(net.requests).toEqual([]);
  });

  it('reads once the headers of the mail of before, and leaves a discussion list out', async () => {
    const old = { list_id: null, list_post: null };
    await mail('member@talk.example', old, 'List-Id: <talk>\r\nList-Post: <mailto:talk@talk.example>');
    const kept = await mail('old@shop.example', old, 'List-Id: <news.shop.example>');
    expect((await list()).map((s) => s.address)).toEqual(['old@shop.example']);
    expect((await q('SELECT list_id, list_post FROM messages WHERE id = $1', [kept]))[0]).toEqual({
      list_id: '<news.shop.example>',
      list_post: '',
    });
    const reads = () => deps.engine.calls.filter((c) => c.method === 'fetchHeaders').length;
    const before = reads();
    expect((await list()).map((s) => s.address)).toEqual(['old@shop.example']);
    expect(reads()).toBe(before);
  });

  it('says how each sender can be left, and offers nothing for a forged one', async () => {
    await mail('one@a.example', { list_unsubscribe_post: POST });
    await mail('mail@a.example', { list_unsubscribe: '<mailto:u@a.example>' });
    await mail('http@a.example', { list_unsubscribe: '<http://a.example/u>' });
    await mail('forged@a.example', { sender_failed: true, list_unsubscribe_post: POST });
    const by = Object.fromEntries((await list()).map((s) => [s.address, [s.method, s.doubtful]]));
    expect(by).toEqual({
      'one@a.example': ['one-click', false],
      'mail@a.example': ['mail', false],
      'http@a.example': ['none', false],
      'forged@a.example': ['none', true],
    });
  });

  it('is done only on a 2xx, never follows a redirection, never reaches a private address', async () => {
    net.dns.set('list.example', ['93.184.216.34']);
    net.dns.set('inside.example', ['10.0.0.5']);
    net.replies.set('https://list.example/moved', {
      status: 302,
      headers: { location: 'https://list.example/x' },
    });
    net.replies.set('https://list.example/broken', { status: 500 });
    net.replies.set('https://list.example/ok', { status: 204 });
    const one = (link: string) => ({ list_unsubscribe: `<${link}>`, list_unsubscribe_post: POST });
    await mail('moved@a.example', one('https://list.example/moved'));
    await mail('broken@a.example', one('https://list.example/broken'));
    await mail('inside@a.example', one('https://inside.example/u'));
    await mail('ok@a.example', one('https://list.example/ok'));
    await list();
    expect(net.requests).toEqual([]);

    for (const [address, state] of [
      ['moved@a.example', 'failed'],
      ['broken@a.example', 'failed'],
      ['inside@a.example', null],
      ['ok@a.example', 'done'],
    ] as const) {
      await leave((await sender(address)).lastMessageId);
      expect([address, (await sender(address)).state]).toEqual([address, state]);
    }
    expect(net.requests.map((r) => r.url.pathname)).toEqual(['/moved', '/broken', '/ok']);
  });

  it('keeps a page to finish until the person says so, and tells when the sender writes again', async () => {
    const first = await mail('page@a.example', { date: ago(30) });
    expect((await leave(first)).data).toMatchObject({ type: 'url' });
    expect(await sender('page@a.example')).toMatchObject({ state: 'page', writesAgain: null });
    expect((await call('POST', `/api/mail/messages/${first}/unsubscribe/done`)).status).toBe(200);
    expect((await sender('page@a.example')).state).toBe('done');

    await q(`UPDATE newsletter_senders SET changed_at = $1 WHERE account_id = $2`, [ago(5), me.acc]);
    await mail('page@a.example', { date: ago(1) });
    expect((await sender('page@a.example')).writesAgain).toBeNull();
    // Trying again within the 10 days keeps the date of « done ».
    await leave((await sender('page@a.example')).lastMessageId);
    await q(`UPDATE newsletter_senders SET changed_at = $1 WHERE account_id = $2`, [ago(13), me.acc]);
    expect(await sender('page@a.example')).toMatchObject({ state: 'done', writesAgain: 12 });
    await q('INSERT INTO block_list (user_id, email_address) VALUES ($1, $2)', [me.id, 'page@a.example']);
    expect((await sender('page@a.example')).blocked).toBe(true);
    // A new attempt after the 10 days replaces it.
    await leave((await sender('page@a.example')).lastMessageId);
    expect((await sender('page@a.example')).state).toBe('page');
  });

  it('keeps a done sender once its mails are in Trash or gone', async () => {
    const id = await mail('gone@a.example');
    await call('POST', `/api/mail/messages/${id}/unsubscribe/done`);
    await q(`UPDATE messages SET folder = 'Trash' WHERE id = $1`, [id]);
    expect(await sender('gone@a.example')).toMatchObject({ state: 'done', count: 0, lastMessageId: id });
    await sql`DELETE FROM messages WHERE id = ${id}::uuid`.execute(db);
    expect(await sender('gone@a.example')).toMatchObject({ state: 'done', count: 0, lastMessageId: null });
  });

  it('names the mails that can still go, never those of Trash, and only to their owner', async () => {
    const inbox = await mail('old@a.example');
    const archived = await mail('old@a.example', { folder: 'Archive', date: ago(2) });
    await mail('old@a.example', { folder: 'Trash' });
    await mail('old@a.example', { folder: 'Junk' });
    await mail('else@a.example');
    expect((await idsOf('OLD@a.example', 'trash')).data).toEqual({ ids: [inbox, archived] });
    expect((await idsOf('old@a.example', 'archive')).data).toEqual({ ids: [inbox] });
    const other = await person();
    expect(await idsOf('old@a.example', 'trash', other)).toMatchObject({
      status: 404,
      data: { error: 'Account not found' },
    });
    // Another person's mail cannot be unsubscribed from either.
    expect((await call('POST', `/api/mail/messages/${inbox}/unsubscribe`, other)).status).toBe(404);
    expect((await call('GET', '/api/mail/newsletters/messages?to=trash')).status).toBe(400);
  });
});
