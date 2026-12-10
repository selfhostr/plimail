// Labels on PGlite with the real schema and the fake engine: the user's labels (users.preferences),
// labelling messages (the server keyword, refused where the folder cannot keep one), and the list and search
// filters.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { normalizePreferencesPatch } from '../auth/preferences.ts';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { createTestApp, createTestDeps, loginCookie, type TestDeps } from '../testing.ts';
import { registerLabelRoutes } from './labels.ts';
import { mailRoutes } from './mail.ts';

const XRW = { 'X-Requested-With': 'Plimail', 'content-type': 'application/json' };

let t: TestDb;
let deps: TestDeps;
let app: ReturnType<typeof createTestApp>['app'];
let cookie = '';
let userId = '';
let otherCookie = '';
let accountId = '';
let n = 0;

const q = async (text: string, values: unknown[] = []) => (await t.pool.query(text, values)).rows;

async function addUser(): Promise<string> {
  const [row] = await q('INSERT INTO users (username) VALUES ($1) RETURNING id', [`u${++n}`]);
  deps.users.add(row.id);
  return row.id;
}

/** A message in the database and on the fake server, at the same UID. */
async function addMessage(folder = 'INBOX', subject = 'Hello', messageId: string | null = `<m${++n}@x>`) {
  const uid = deps.engine.seed(accountId, folder, { messageId });
  const [row] = await q(
    `INSERT INTO messages (account_id, uid, folder, message_id, subject, from_email, date, flags)
     VALUES ($1, $2, $3, $4, $5, 'a@example.org', now(), '[]'::jsonb) RETURNING id`,
    [accountId, uid, folder, messageId, subject],
  );
  return row.id as string;
}

const call = (method: string, path: string, body?: unknown, as = cookie) =>
  app.request(path, {
    method,
    headers: { cookie: as, ...XRW },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

const makeLabel = async (name: string, color?: string) => {
  const res = await call('POST', '/api/labels', { name, ...(color ? { color } : {}) });
  expect(res.status).toBe(201);
  return ((await res.json()) as { label: { id: string; keyword: string } }).label;
};

const rowsOf = async (path: string) =>
  ((await (await call('GET', path)).json()) as { messages: Array<{ id: string; labels: string[] }> })
    .messages;

beforeAll(async () => {
  t = await createTestDb({ backend: 'pglite' });
});
afterAll(() => t.close());

beforeEach(async () => {
  await q('DELETE FROM messages');
  deps = createTestDeps({}, t.db);
  app = createTestApp(deps, { routes: [registerLabelRoutes, mailRoutes()] }).app;
  userId = await addUser();
  cookie = await loginCookie(deps, { userId });
  otherCookie = await loginCookie(deps, { userId: await addUser() });
  const [acc] = await q(
    `INSERT INTO email_accounts (user_id, name, email_address) VALUES ($1, 'Work', $2) RETURNING id`,
    [userId, `w${++n}@example.org`],
  );
  accountId = acc.id;
});

describe('label rows', () => {
  it('creates, lists, renames and recolours a label', async () => {
    const created = await call('POST', '/api/labels', { name: '  Invoices ', color: '#AA00BB' });
    expect(created.status).toBe(201);
    const { label } = (await created.json()) as { label: Record<string, string> };
    expect(label).toMatchObject({ name: 'Invoices', color: '#aa00bb' });
    expect(label.keyword).toMatch(/^\$plimail_[0-9a-f]{12}$/);

    const renamed = await call('PATCH', `/api/labels/${label.id}`, { name: 'Bills' });
    expect(renamed.status).toBe(200);
    const list = (await (await call('GET', '/api/labels')).json()) as {
      labels: Array<Record<string, string>>;
    };
    expect(list.labels).toHaveLength(1);
    expect(list.labels[0]).toMatchObject({
      id: label.id,
      name: 'Bills',
      color: '#aa00bb',
      keyword: label.keyword,
    });
  });

  it('refuses a duplicate name whatever its case, and a bad name or colour', async () => {
    await makeLabel('Work');
    expect((await call('POST', '/api/labels', { name: 'work' })).status).toBe(409);
    expect((await call('POST', '/api/labels', { name: '   ' })).status).toBe(400);
    expect((await call('POST', '/api/labels', { name: 'x'.repeat(51) })).status).toBe(400);
    expect((await call('POST', '/api/labels', { name: 'Ok', color: 'red' })).status).toBe(400);
    const other = await makeLabel('Other');
    expect((await call('PATCH', `/api/labels/${other.id}`, { name: 'WORK' })).status).toBe(409);
  });

  it('compares names without case or accents, and keeps the labels out of PATCH /api/auth/preferences', async () => {
    await makeLabel('Équipe');
    expect((await call('POST', '/api/labels', { name: 'equipe' })).status).toBe(409);
    const patched = normalizePreferencesPatch({ mailLabels: [], threadedView: true });
    expect('set' in patched && Object.keys(patched.set)).not.toContain('mailLabels');
    const [row] = await q('SELECT preferences FROM users WHERE id = $1', [userId]);
    expect(row.preferences.mailLabels).toHaveLength(1);
  });

  it('ignores a stored entry that is not well formed', async () => {
    const good = await makeLabel('Good');
    await q(
      `UPDATE users SET preferences = jsonb_set(preferences, '{mailLabels}', preferences->'mailLabels' || '[{"id":"x","name":"Bad"}]'::jsonb) WHERE id = $1`,
      [userId],
    );
    const list = (await (await call('GET', '/api/labels')).json()) as { labels: Array<{ id: string }> };
    expect(list.labels.map((l) => l.id)).toEqual([good.id]);
  });

  it("keeps one user's labels from another", async () => {
    const mine = await makeLabel('Mine');
    expect(
      ((await (await call('GET', '/api/labels', undefined, otherCookie)).json()) as { labels: [] }).labels,
    ).toEqual([]);
    expect((await call('PATCH', `/api/labels/${mine.id}`, { name: 'Taken' }, otherCookie)).status).toBe(404);
    expect((await call('DELETE', `/api/labels/${mine.id}`, undefined, otherCookie)).status).toBe(404);
    expect((await call('DELETE', `/api/labels/${mine.id}`)).status).toBe(200);
  });
});

describe('labelling messages', () => {
  it('stores the keyword on the server, shows the label on the row and removes it again', async () => {
    const label = await makeLabel('Invoices');
    const id = await addMessage();
    const res = await call('POST', '/api/labels/apply', { ids: [id], add: [label.id] });
    expect(await res.json()).toEqual({ ok: true, updated: [id], failed: [] });
    const [msg] = deps.engine.messages(accountId, 'INBOX');
    expect([...(msg?.flags ?? [])]).toEqual([label.keyword]);
    expect((await rowsOf('/api/mail/messages'))[0]?.labels).toEqual([label.id]);

    const gone = await call('POST', '/api/labels/apply', { ids: [id], remove: [label.id] });
    expect(await gone.json()).toEqual({ ok: true, updated: [id], failed: [] });
    expect([...(deps.engine.messages(accountId, 'INBOX')[0]?.flags ?? [])]).toEqual([]);
    expect((await rowsOf('/api/mail/messages'))[0]?.labels).toEqual([]);
  });

  it("shows a keyword another client set, read by the sync into the row's flags", async () => {
    const label = await makeLabel('From phone');
    const id = await addMessage();
    await q(`UPDATE messages SET flags = $2::jsonb WHERE id = $1`, [
      id,
      JSON.stringify(['\\Seen', label.keyword]),
    ]);
    expect((await rowsOf('/api/mail/messages'))[0]?.labels).toEqual([label.id]);
    expect((await rowsOf(`/api/mail/messages?label=${label.id}`)).map((r) => r.id)).toEqual([id]);
  });

  it('refuses the label where the folder cannot hold a keyword, and keeps nothing of it', async () => {
    const label = await makeLabel('Nowhere');
    const id = await addMessage('Old');
    const fine = await addMessage();
    deps.engine.noKeywordFolders.add(`${accountId}\u0000Old`);
    const sent = vi.spyOn(deps.hub, 'send');
    const res = await call('POST', '/api/labels/apply', { ids: [id, fine], add: [label.id] });
    expect(await res.json()).toEqual({ ok: true, updated: [fine], failed: [{ id, reason: 'unsupported' }] });
    expect([...(deps.engine.messages(accountId, 'Old')[0]?.flags ?? [])]).toEqual([]);
    expect((await rowsOf(`/api/mail/messages?accountId=${accountId}&folder=Old`))[0]?.labels).toEqual([]);
    expect(sent).toHaveBeenCalledWith(userId, {
      type: 'message_flags',
      changes: [{ id: fine, labels: [label.id] }],
    });
  });

  it('labels many messages at once, with several labels', async () => {
    const a = await makeLabel('A');
    const b = await makeLabel('B');
    const ids = [await addMessage(), await addMessage(), await addMessage()];
    const res = await call('POST', '/api/labels/apply', { ids, add: [a.id, b.id] });
    expect(((await res.json()) as { updated: string[] }).updated.sort()).toEqual([...ids].sort());
    for (const row of await rowsOf('/api/mail/messages')) expect(row.labels).toEqual([a.id, b.id]);
  });

  it("reports a message that is not the user's as not found and touches nothing of it", async () => {
    const label = await makeLabel('Mine');
    const [theirAcc] = await q(
      `INSERT INTO email_accounts (user_id, name, email_address) VALUES ($1, 'T', 't@example.org') RETURNING id`,
      [await addUser()],
    );
    const [theirs] = await q(
      `INSERT INTO messages (account_id, uid, folder, message_id, subject, flags) VALUES ($1, 1, 'INBOX', '<t@x>', 'Theirs', '[]') RETURNING id`,
      [theirAcc.id],
    );
    const res = await call('POST', '/api/labels/apply', { ids: [theirs.id], add: [label.id] });
    expect(await res.json()).toEqual({
      ok: true,
      updated: [],
      failed: [{ id: theirs.id, reason: 'not_found' }],
    });
    expect(deps.engine.calls.filter((c) => c.method === 'setKeywords')).toEqual([]);
  });

  it("refuses another user's label, and adding and removing the same one", async () => {
    const mine = await makeLabel('Mine');
    const id = await addMessage();
    expect((await call('POST', '/api/labels/apply', { ids: [id], add: [mine.id] }, otherCookie)).status).toBe(
      404,
    );
    expect(
      (await call('POST', '/api/labels/apply', { ids: [id], add: [mine.id], remove: [mine.id] })).status,
    ).toBe(400);
    expect((await call('POST', '/api/labels/apply', { ids: [id] })).status).toBe(400);
  });

  it('does not write the row when the server did not confirm', async () => {
    const label = await makeLabel('Flaky');
    const id = await addMessage();
    deps.engine.failNext('setKeywords');
    const res = await call('POST', '/api/labels/apply', { ids: [id], add: [label.id] });
    expect(await res.json()).toEqual({ ok: true, updated: [], failed: [{ id, reason: 'imap' }] });
    expect((await rowsOf('/api/mail/messages'))[0]?.labels).toEqual([]);
  });

  it('deleting a label drops its mark on the rows', async () => {
    const label = await makeLabel('Gone');
    const id = await addMessage();
    await call('POST', '/api/labels/apply', { ids: [id], add: [label.id] });
    await call('DELETE', `/api/labels/${label.id}`);
    expect((await rowsOf('/api/mail/messages'))[0]?.labels).toEqual([]);
  });
});

describe('filters', () => {
  it("filters a list by label, and an id that is not the user's keeps nothing", async () => {
    const label = await makeLabel('Pick');
    const [one, two] = [await addMessage(), await addMessage()];
    await call('POST', '/api/labels/apply', { ids: [one], add: [label.id] });
    expect((await rowsOf(`/api/mail/messages?label=${label.id}`)).map((r) => r.id)).toEqual([one]);
    expect((await rowsOf(`/api/mail/messages?label=${label.id}&threaded=true`)).map((r) => r.id)).toEqual([
      one,
    ]);
    expect((await rowsOf('/api/mail/messages')).map((r) => r.id).sort()).toEqual([one, two].sort());
    expect(await rowsOf('/api/mail/messages?label=not-an-id')).toEqual([]);
    const other = await (
      await call('GET', `/api/mail/messages?label=${label.id}`, undefined, otherCookie)
    ).json();
    expect((other as { messages: unknown[] }).messages).toEqual([]);
  });

  it('lists a label across folders when no folder is named, and in that folder only when one is', async () => {
    const label = await makeLabel('Trip');
    const [inbox, archived] = [await addMessage(), await addMessage('Archive')];
    await call('POST', '/api/labels/apply', { ids: [inbox, archived], add: [label.id] });
    expect((await rowsOf(`/api/mail/messages?label=${label.id}`)).map((r) => r.id).sort()).toEqual(
      [inbox, archived].sort(),
    );
    expect((await rowsOf(`/api/mail/messages?label=${label.id}&folder=INBOX`)).map((r) => r.id)).toEqual([
      inbox,
    ]);
  });

  it('finds labelled mail with label: in the search, quoted or negated', async () => {
    const label = await makeLabel('Tax stuff');
    const [one, two] = [await addMessage('INBOX', 'Return'), await addMessage('INBOX', 'Lunch')];
    await call('POST', '/api/labels/apply', { ids: [one], add: [label.id] });
    const search = async (query: string) =>
      (await rowsOf(`/api/search?q=${encodeURIComponent(query)}`)).map((r) => r.id);
    expect(await search('label:"tax stuff"')).toEqual([one]);
    expect(await search('label:TAX* ')).toEqual([]);
    expect(await search('-label:"Tax Stuff" is:unread')).toEqual([two]);
    expect(await search('return label:"tax stuff"')).toEqual([one]);
    expect(await search('lunch label:"tax stuff"')).toEqual([]);
  });
});
