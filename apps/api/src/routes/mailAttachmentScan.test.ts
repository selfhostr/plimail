// mail.getAttachmentScan (specs/api/mail-read.md#mailgetattachmentscan) on real rows (PGlite) and the fake
// engine: one verdict per stored attachment, the bytes read once, a part that fails falls back to its name.
// Answers are checked against the contract (createTestApp validates responses).
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { addUser } from '../calendar/testDb.ts';
import { AttachmentScanner } from '../mail/attachmentScanner.ts';
import { MailRuntime } from '../mail/context.ts';
import { cleanPdf, docx, windowsProgram, zip } from '../mail/scanFixtures.ts';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { createTestApp, createTestDeps, loginCookie, type TestDeps } from '../testing.ts';
import { mailRoutes } from './mail.ts';

let t: TestDb;
let deps: TestDeps;
let app: ReturnType<typeof createTestApp>['app'];
let cookie: string;
let accountId: string;
let n = 0;

beforeEach(async () => {
  t = await createTestDb();
  deps = createTestDeps({}, t.db);
  ({ app } = createTestApp(deps, {
    routes: [mailRoutes(new MailRuntime(), undefined, undefined, new AttachmentScanner())],
  }));
  const userId = await addUser(t.db, 'ana');
  deps.users.add(userId);
  cookie = await loginCookie(deps, { userId });
  accountId = await account(userId);
});
afterEach(async () => {
  await t.close();
});

async function account(owner: string) {
  const [row] = (
    await t.pool.query(
      'INSERT INTO email_accounts (user_id, name, email_address) VALUES ($1, $2, $3) RETURNING id',
      [owner, 'Work', `w${++n}@example.org`],
    )
  ).rows;
  await t.pool.query(
    "INSERT INTO folders (account_id, name, path, delimiter) VALUES ($1, 'INBOX', 'INBOX', '/')",
    [row.id],
  );
  deps.engine.addFolder(row.id, 'INBOX');
  return row.id as string;
}

type Part = { data: Uint8Array; filename: string; onServer?: boolean };

/** A message with attachments at parts 2, 3, ..., on the fake server (unless `onServer: false`) and in the database. */
async function message(parts: Part[], acc = accountId) {
  const messageId = `m${++n}@example.org`;
  const uid = deps.engine.seed(acc, 'INBOX', {
    messageId,
    parts: Object.fromEntries(
      parts.flatMap((p, i) =>
        p.onServer === false
          ? []
          : [
              [
                String(i + 2),
                { content: p.data, contentType: 'application/octet-stream', filename: p.filename },
              ],
            ],
      ),
    ),
  });
  const attachments = parts.map((p, i) => ({
    part: String(i + 2),
    filename: p.filename,
    type: 'application/octet-stream',
    size: p.data.byteLength,
  }));
  const [row] = (
    await t.pool.query(
      `INSERT INTO messages (account_id, folder, uid, message_id, subject, date, attachments)
       VALUES ($1, 'INBOX', $2, $3, 'files', now(), $4) RETURNING id`,
      [acc, uid, messageId, JSON.stringify(attachments)],
    )
  ).rows;
  return row.id as string;
}

const scan = (id: string, who = cookie) =>
  app.request(`/api/mail/messages/${id}/attachment-scan`, { headers: { cookie: who } });
const fetches = () => deps.engine.calls.filter((c) => c.method === 'fetchParts').length;

describe('mail.getAttachmentScan', () => {
  it('answers one verdict per attachment, in the stored order', async () => {
    const id = await message([
      { data: cleanPdf(), filename: 'rapport.pdf' },
      { data: windowsProgram(), filename: 'facture.pdf' },
      { data: docx([{ name: 'word/vbaProject.bin' }]), filename: 'contrat.docx' },
      { data: zip([{ name: 'setup.exe' }]), filename: 'photos.zip' },
    ]);
    const res = await scan(id);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      attachments: [
        { part: '2', verdict: 'ok', reasons: [], scanned: true },
        { part: '3', verdict: 'danger', reasons: ['executableContent'], scanned: true },
        { part: '4', verdict: 'warn', reasons: ['macros'], scanned: true },
        { part: '5', verdict: 'danger', reasons: ['archiveExecutable'], scanned: true },
      ],
    });
  });

  it('reads the bytes once: the next request answers from the verdicts kept', async () => {
    const id = await message([{ data: cleanPdf(), filename: 'a.pdf' }]);
    const first = await (await scan(id)).json();
    expect(fetches()).toBe(1);
    expect(await (await scan(id)).json()).toEqual(first);
    expect(fetches()).toBe(1);
  });

  it('a part the server does not return is scanned by name, the others by their bytes', async () => {
    const id = await message([
      { data: windowsProgram(), filename: 'facture.pdf.exe', onServer: false },
      { data: windowsProgram(), filename: 'notes.txt' },
    ]);
    expect(await (await scan(id)).json()).toEqual({
      attachments: [
        { part: '2', verdict: 'danger', reasons: ['dangerousExtension', 'doubleExtension'], scanned: false },
        { part: '3', verdict: 'danger', reasons: ['executableContent'], scanned: true },
      ],
    });
  });

  it('an engine failure is not a 500: every part falls back to its name', async () => {
    const id = await message([{ data: cleanPdf(), filename: 'page.html' }]);
    deps.engine.failNext('fetchParts', new Error('connection reset'));
    const res = await scan(id);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      attachments: [{ part: '2', verdict: 'warn', reasons: ['riskyExtension'], scanned: false }],
    });
  });

  it('answers an empty list for a message without attachments', async () => {
    const id = await message([]);
    expect(await (await scan(id)).json()).toEqual({ attachments: [] });
    expect(fetches()).toBe(0);
  });

  it('is 404 for another user, 400 for a bad id, 401 signed out', async () => {
    const otherUser = await addUser(t.db, 'bob');
    const id = await message([{ data: cleanPdf(), filename: 'a.pdf' }], await account(otherUser));
    const res = await scan(id);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'Message not found' });
    expect(fetches()).toBe(0);
    const bad = await scan('not-an-id');
    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({ error: 'Invalid message id' });
    expect((await scan(id, '')).status).toBe(401);
  });
});
