// Shared by the tests of the inline-image jobs: users, an account, bodies with base64 images.
import type { TestDb } from '../src/testing/db.ts';

export const USER = '00000000-0000-4000-8000-000000000001';
export const ACC = '00000000-0000-4000-8000-0000000000a1';

export async function seedAccount(t: TestDb): Promise<void> {
  await t.pool.query("INSERT INTO users (id, username) VALUES ($1,'u1')", [USER]);
  await t.pool.query(
    "INSERT INTO email_accounts (id, user_id, name, email_address) VALUES ($1,$2,'A','a@x.org')",
    [ACC, USER],
  );
}

/** Deterministic bytes: the same seed gives the same image. */
export function imageBytes(seed: number, size = 3000): Buffer {
  const b = Buffer.alloc(size);
  for (let i = 0; i < size; i++) b[i] = (seed * 31 + i * 7 + (i >> 3)) & 0xff;
  return b;
}

export const dataUri = (seed: number, size = 3000, type = 'image/png') =>
  `data:${type};base64,${imageBytes(seed, size).toString('base64')}`;

export const bodyWith = (...seeds: number[]) =>
  `<div>hello</div>${seeds.map((s) => `<img src="${dataUri(s)}" alt="i${s}">`).join('<br>')}<p>bye</p>`;

let counter = 0;
export async function addMessage(
  t: TestDb,
  html: string | null,
  opts: { id?: string; uid?: number } = {},
): Promise<string> {
  const uid = opts.uid ?? ++counter + 1000;
  const { rows } = await t.pool.query(
    `INSERT INTO messages (${opts.id ? 'id, ' : ''}account_id, uid, folder, message_id, subject, body_html, body_text)
     VALUES (${opts.id ? '$4, ' : ''}$1, $2, 'INBOX', $3, 's', ${opts.id ? '$5' : '$4'}, 't') RETURNING id`,
    opts.id ? [ACC, uid, `<m${uid}@x>`, opts.id, html] : [ACC, uid, `<m${uid}@x>`, html],
  );
  return rows[0].id as string;
}

export const bodyOf = async (t: TestDb, id: string): Promise<string | null> =>
  (await t.pool.query('SELECT body_html FROM messages WHERE id = $1', [id])).rows[0]?.body_html ?? null;

export const silentLog = () => {
  const lines: { level: string; obj: unknown; msg: unknown }[] = [];
  const at = (level: string) => (obj: unknown, msg?: unknown) => {
    if (level === 'error') console.error(obj);
    lines.push({ level, obj, msg });
  };
  return { info: at('info'), warn: at('warn'), error: at('error'), lines };
};
