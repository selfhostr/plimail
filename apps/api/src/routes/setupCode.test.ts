// The setup code of a server without a user (specs/api/auth.md#authregister), on a real schema.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { announceSetupCode, newSetupCode, setupCodeFromEnv, setupCodeMatches } from '../auth/setupCode.ts';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { createTestApp, createTestDeps, jsonOf } from '../testing.ts';

const CODE = 'ABCD-EFGH-JKMN';
let t: TestDb;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(() => t.close());
beforeEach(async () => {
  await t.pool.query('TRUNCATE users, system_settings CASCADE');
});

function build(setupCode: string | null = CODE) {
  const deps = createTestDeps({}, t.db);
  deps.auth.setupCode = setupCode;
  const { app } = createTestApp(deps);
  const register = async (body: object) => {
    const res = await app.request('/api/auth/register', {
      method: 'POST',
      headers: { 'X-Requested-With': 'Plimail', 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'root', password: 'long enough', ...body }),
    });
    return { status: res.status, body: await jsonOf(res) };
  };
  const status = async () => jsonOf(await app.request('/api/auth/registration-status'));
  return { register, status };
}
const users = async () => (await t.pool.query('SELECT username, is_admin FROM users ORDER BY username')).rows;

describe('the first account', () => {
  it('needs the code, whose case, spaces and hyphens do not matter', async () => {
    const { register, status } = build();
    expect(await status()).toMatchObject({ open: true, setup: true });
    expect(await register({})).toMatchObject({ status: 403, body: { code: 'setup_code_required' } });
    for (const setupCode of ['ABCD-EFGH-JKMP', '-', 12, {}])
      expect(await register({ setupCode })).toMatchObject({ status: 403 });
    expect(await users()).toEqual([]);
    expect((await register({ setupCode: ' abcd efgh-jkmn ' })).status).toBe(200);
    expect(await users()).toEqual([{ username: 'root', is_admin: true }]);
  });

  it('guessing is counted by the sign-in budget', async () => {
    const { register } = build();
    const tried: number[] = [];
    for (let i = 0; i < 40 && tried.at(-1) !== 429; i++)
      tried.push((await register({ setupCode: `WRONG-${i}` })).status);
    expect(tried.at(-1)).toBe(429);
    expect(await users()).toEqual([]);
  });
});

describe('a server that has a user', () => {
  it('never asks for the code, and ignores one', async () => {
    await t.pool.query("INSERT INTO users (username, is_admin) VALUES ('alice', true)");
    await t.pool.query(
      `INSERT INTO system_settings (key, value) VALUES ('registration_open', 'true')
       ON CONFLICT (key) DO UPDATE SET value = 'true'`,
    );
    const { register, status } = build();
    expect(await status()).toEqual({ open: true, internalAuthDisabled: false });
    expect((await register({ username: 'bob' })).status).toBe(200);
    expect((await register({ username: 'carl', setupCode: 'whatever' })).status).toBe(200);
    expect(await users()).toEqual([
      { username: 'alice', is_admin: true },
      { username: 'bob', is_admin: false },
      { username: 'carl', is_admin: false },
    ]);
  });

  it('logs nothing at start; without a user, the code, or only the name of the setting that holds it', async () => {
    const said = async (configured: boolean) => {
      const warn = vi.fn();
      await announceSetupCode(t.db, { warn, isLevelEnabled: () => true }, CODE, configured);
      return warn.mock.calls.map(([line]) => String(line));
    };
    expect((await said(false))[0]).toContain(CODE);
    const [configured] = await said(true);
    expect(configured).toContain('SETUP_CODE');
    expect(configured).not.toContain(CODE);
    await t.pool.query("INSERT INTO users (username) VALUES ('alice')");
    expect(await said(false)).toEqual([]);
  });
});

it('a code is new each time, and SETUP_CODE is not a short one', () => {
  expect(newSetupCode()).toMatch(/^([2-9A-HJ-NP-Z]{4}-){2}[2-9A-HJ-NP-Z]{4}$/);
  expect(newSetupCode()).not.toBe(newSetupCode());
  expect(setupCodeFromEnv(undefined)).toBeNull();
  expect(setupCodeFromEnv('  ')).toBeNull();
  expect(setupCodeFromEnv('lab-setup-code')).toBe('lab-setup-code');
  expect(() => setupCodeFromEnv('a-b-c-1')).toThrow(/SETUP_CODE/);
  expect(setupCodeMatches(CODE, undefined)).toBe(false);
});
