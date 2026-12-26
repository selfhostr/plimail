// The setup code of a server without a user (specs/api/auth.md#authregister), on a real schema.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { announceSetupCode, newSetupCode, SetupCode, setupCodeFromEnv } from '../auth/setupCode.ts';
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

function build(configured: string | null = CODE) {
  const deps = createTestDeps({}, t.db);
  deps.auth.setupCode = new SetupCode(configured);
  const warn = vi.spyOn(deps.log, 'warn');
  vi.spyOn(deps.log, 'isLevelEnabled').mockReturnValue(true);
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
  const said = () => warn.mock.calls.map((call) => String(call[0])).filter((l) => l.includes('Setup code'));
  return { deps, register, status, said };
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

  it('logs nothing at start, even with SETUP_CODE', async () => {
    await t.pool.query("INSERT INTO users (username) VALUES ('alice')");
    const warn = vi.fn();
    await announceSetupCode(t.db, { warn, isLevelEnabled: () => true }, new SetupCode(null));
    await announceSetupCode(t.db, { warn, isLevelEnabled: () => true }, new SetupCode(CODE));
    expect(warn).not.toHaveBeenCalled();
  });
});

describe('the line of the log', () => {
  const started = async (code: SetupCode) => {
    const warn = vi.fn();
    await announceSetupCode(t.db, { warn, isLevelEnabled: () => true }, code);
    await announceSetupCode(t.db, { warn, isLevelEnabled: () => true }, code);
    return warn.mock.calls.map(([line]) => String(line));
  };

  it('is written once, with a code that works', async () => {
    const code = new SetupCode(null);
    const lines = await started(code);
    expect(lines).toHaveLength(1);
    expect(code.matches(lines[0]?.split(': ').at(-1))).toBe(true);
  });

  it('does not echo SETUP_CODE', async () => {
    const [line] = await started(new SetupCode(CODE));
    expect(line).toContain('Setup code: the one set in SETUP_CODE.');
    expect(line).not.toContain(CODE);
  });
});

describe('after the first account', () => {
  it('a code of its own is dead: an emptied server writes and asks for a new one', async () => {
    const { register, status, said } = build(null);
    await status();
    await status();
    const first = said()[0]?.split(': ').at(-1) as string;
    expect(said()).toHaveLength(1);
    expect((await register({ setupCode: first })).status).toBe(200);
    await t.pool.query('TRUNCATE users CASCADE');

    expect(await register({ setupCode: first })).toMatchObject({ body: { code: 'setup_code_wrong' } });
    await status();
    expect(said()).toHaveLength(2);
    const second = said()[1]?.split(': ').at(-1) as string;
    expect(second).not.toBe(first);
    expect((await register({ setupCode: second })).status).toBe(200);
  });

  it('a server with a user writes nothing when asked its status', async () => {
    const { status, said } = build(null);
    await t.pool.query("INSERT INTO users (username) VALUES ('alice')");
    await status();
    expect(said()).toEqual([]);
  });

  it('an emptied database with password sign-in off still takes a first account that can sign in', async () => {
    await t.pool.query(
      `INSERT INTO system_settings (key, value)
       VALUES ('registration_open', 'false'), ('internal_auth_disabled', 'true')`,
    );
    const { register, status } = build();
    expect(await status()).toEqual({ open: true, internalAuthDisabled: false, setup: true });
    expect((await register({ setupCode: CODE })).status).toBe(200);
    expect(await status()).toEqual({ open: false, internalAuthDisabled: false });
  });
});

it('a code is new each time, and SETUP_CODE is not a short one', () => {
  expect(newSetupCode()).toMatch(/^([2-9A-HJ-NP-Z]{4}-){2}[2-9A-HJ-NP-Z]{4}$/);
  expect(newSetupCode()).not.toBe(newSetupCode());
  expect(setupCodeFromEnv(undefined)).toBeNull();
  expect(setupCodeFromEnv('  ')).toBeNull();
  expect(setupCodeFromEnv('lab-setup-code')).toBe('lab-setup-code');
  expect(() => setupCodeFromEnv('a-b-c-1')).toThrow(/SETUP_CODE/);
  expect(() => setupCodeFromEnv('x'.repeat(129))).toThrow(/SETUP_CODE/);
  expect(new SetupCode(CODE).matches(undefined)).toBe(false);
});
