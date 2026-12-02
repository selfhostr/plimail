import { createDb } from '@plimail/core';
import type { ImapFlow } from 'imapflow';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { hasSnippetBacklog, indexSnippets, type SnippetDeps } from './snippets.ts';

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

type ServerMsg = { plain?: string; html?: string };

/** A server holding a few messages per folder, answering BODYSTRUCTURE and part downloads. */
class FakeServer {
  boxes = new Map<string, Map<number, ServerMsg>>();
  fetches = 0;
  downloads = 0;
  refuse = false;

  client(): ImapFlow {
    let selected = '';
    const self = this;
    return {
      usable: true,
      async getMailboxLock(path: string) {
        if (self.refuse) throw new Error('Too many simultaneous connections');
        if (!self.boxes.has(path)) throw new Error('Mailbox does not exist');
        selected = path;
        return { path, release() {} };
      },
      async fetchAll(range: string) {
        self.fetches++;
        const box = self.boxes.get(selected) ?? new Map();
        return range
          .split(',')
          .map(Number)
          .filter((u) => box.has(u))
          .map((uid) => {
            const m = box.get(uid) as ServerMsg;
            const leaf = (type: string, part: string) => ({
              part,
              type,
              parameters: { charset: 'utf-8' },
              size: 10,
            });
            const kids = [
              ...(m.plain !== undefined ? [leaf('text/plain', '1')] : []),
              ...(m.html !== undefined ? [leaf('text/html', m.plain !== undefined ? '2' : '1')] : []),
            ];
            const bodyStructure =
              kids.length === 1
                ? { ...kids[0], part: undefined }
                : { type: 'multipart/alternative', childNodes: kids };
            return { seq: uid, uid, bodyStructure };
          });
      },
      async download(uid: string, part: string) {
        self.downloads++;
        const m = self.boxes.get(selected)?.get(Number(uid)) as ServerMsg;
        const isHtml = part === '2' || m.plain === undefined;
        const body = (isHtml ? m.html : m.plain) ?? '';
        return {
          meta: {},
          content: (async function* () {
            yield Buffer.from(body);
          })(),
        };
      },
    } as unknown as ImapFlow;
  }
}

describe.skipIf(!url)('snippet indexer (postgres)', () => {
  const { db, pool } = createDb({ databaseUrl: url ?? 'postgres://x' }, silent);
  let accountId = '';
  let server: FakeServer;
  let deps: SnippetDeps;

  const insert = (folder: string, uid: number, snippet: string | null = null, daysAgo = uid) =>
    pool.query(
      `INSERT INTO messages (account_id, uid, folder, message_id, subject, date, snippet)
       VALUES ($1, $2, $3, $4, 's', now() - make_interval(days => $5), $6)`,
      [accountId, uid, folder, `<${folder}-${uid}>`, daysAgo, snippet],
    );
  const done = (r: { snippet: string | null; tried: boolean }) => r.snippet !== null || r.tried;
  const rows = async () =>
    (
      await pool.query(
        `SELECT folder, uid::int, snippet, snippet_attempted_at IS NOT NULL AS tried
           FROM messages WHERE account_id = $1 ORDER BY folder, uid`,
        [accountId],
      )
    ).rows;

  beforeAll(async () => {
    const u = await pool.query(
      `INSERT INTO users (username, password_hash) VALUES ('snip-' || gen_random_uuid(), 'x') RETURNING id`,
    );
    const a = await pool.query(
      `INSERT INTO email_accounts (user_id, name, email_address) VALUES ($1, 't', 't@e.test') RETURNING id`,
      [u.rows[0].id],
    );
    accountId = a.rows[0].id;
  });
  beforeEach(async () => {
    await pool.query('DELETE FROM messages WHERE account_id = $1', [accountId]);
    server = new FakeServer();
    server.boxes.set(
      'INBOX',
      new Map<number, ServerMsg>([
        [1, { plain: 'Hello Anna, the keys are under the mat.' }],
        [
          2,
          {
            html: '<html><head><style>p{color:red}</style></head><body><p>Your order shipped</p></body></html>',
          },
        ],
        [4, { plain: 'never read' }],
      ]),
    );
    server.boxes.set('Archive', new Map([[1, { plain: 'Old news', html: '<p>Old news</p>' }]]));
    deps = { db, log: silent, withClient: async (_a, fn) => fn(server.client()), sleep: async () => {} };
  });
  afterAll(async () => {
    await pool.end();
  });

  it('fills previews, marks the rows it found nothing for, and never selects either again', async () => {
    await insert('INBOX', 1);
    await insert('INBOX', 2);
    await insert('INBOX', 3); // gone from the server
    await insert('INBOX', 4, 'kept');
    await insert('Archive', 1);

    expect(await hasSnippetBacklog(db, accountId)).toBe(true);
    const res = await indexSnippets(deps, accountId);
    expect(res).toMatchObject({ indexed: 3, attempted: 4, stopped: 'done' });
    expect(await rows()).toEqual([
      { folder: 'Archive', uid: 1, snippet: 'Old news', tried: false },
      { folder: 'INBOX', uid: 1, snippet: 'Hello Anna, the keys are under the mat.', tried: false },
      { folder: 'INBOX', uid: 2, snippet: 'Your order shipped', tried: false },
      { folder: 'INBOX', uid: 3, snippet: null, tried: true },
      { folder: 'INBOX', uid: 4, snippet: 'kept', tried: false },
    ]);

    expect(await hasSnippetBacklog(db, accountId)).toBe(false);
    const fetches = server.fetches;
    expect(await indexSnippets(deps, accountId)).toMatchObject({ batches: 0, stopped: 'done' });
    expect(server.fetches).toBe(fetches);
  });

  it('stops on a provider refusal without marking anything, and resumes later', async () => {
    await insert('INBOX', 1);
    server.refuse = true;
    expect(await indexSnippets(deps, accountId)).toMatchObject({ attempted: 0, stopped: 'refusal' });
    expect((await rows())[0]).toMatchObject({ snippet: null, tried: false });
    server.refuse = false;
    expect(await indexSnippets(deps, accountId)).toMatchObject({ indexed: 1, stopped: 'done' });
  });

  it('caps a run, newest first, and lets a failing folder not hold up the others', async () => {
    await insert('INBOX', 1, null, 5);
    await insert('INBOX', 2, null, 1);
    expect(await indexSnippets(deps, accountId, { batchSize: 1, maxBatches: 1 })).toMatchObject({
      attempted: 1,
      stopped: 'capped',
    });
    expect((await rows()).map((r) => [r.uid, done(r)])).toEqual([
      [1, false],
      [2, true],
    ]);

    await insert('Deleted folder', 7);
    await insert('Deleted folder', 8);
    const res = await indexSnippets(deps, accountId);
    expect(res.stopped).toBe('done');
    expect((await rows()).filter((r) => r.folder === 'INBOX').every(done)).toBe(true);
  });

  it('indexes INBOX before a larger folder', async () => {
    for (const uid of [1, 2, 3]) await insert('Archive', uid + 10);
    server.boxes.set(
      'Archive',
      new Map([
        [11, { plain: 'a' }],
        [12, { plain: 'b' }],
        [13, { plain: 'c' }],
      ]),
    );
    await insert('INBOX', 1);
    expect(await indexSnippets(deps, accountId, { batchSize: 1, maxBatches: 1 })).toMatchObject({
      attempted: 1,
      stopped: 'capped',
    });
    expect((await rows()).filter(done).map((r) => r.folder)).toEqual(['INBOX']);
  });
});
