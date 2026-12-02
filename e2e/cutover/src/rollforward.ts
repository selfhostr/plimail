// Step 5: back to the new backend after a rollback (docs/GATES.md, G4, "Sessions after a rollback and a
// roll-forward"). The old backend keeps its sessions in Redis and never touches `sessions` nor
// `user_session_epochs`: a password it reset does not end the sessions the new backend opened before the
// rollback. The runbook says to run `TRUNCATE sessions;` before the new backend starts again; this step
// shows why, then that the step works.
import { HttpClient, short, signIn } from './api.ts';
import type { CutoverConfig } from './config.ts';
import { withDb } from './db.ts';
import type { Checks } from './report.ts';
import type { Rewritten } from './reverse.ts';
import { type NewBackend, newUrl, startNew, stopLegacy } from './stack.ts';
import type { World } from './world.ts';

/** A copy of `client`'s cookies on a client of `baseUrl`: the same session against another process. */
export function sameSession(client: HttpClient, baseUrl: string): HttpClient {
  const copy = new HttpClient(baseUrl);
  const header = client.jar.header();
  if (header) copy.jar.store(header.split('; '));
  return copy;
}

const sessionRows = (cfg: CutoverConfig) =>
  withDb(cfg, async (db) => Number((await db.query('SELECT count(*) AS n FROM sessions')).rows[0]?.n ?? 0));

/**
 * Runs with the old backend up after step 4 (user2's password reset by it). Leaves the old backend stopped
 * and the new one stopped.
 */
export async function rollForward(
  cfg: CutoverConfig,
  world: World,
  rw: Rewritten,
  checks: Checks,
  newLog: string,
  log: (s: string) => void,
): Promise<void> {
  const baseUrl = newUrl(cfg);
  const stale = rw.newSessions;
  let backend: NewBackend | undefined;
  try {
    log('step 5: back to the new backend, first without TRUNCATE sessions');
    stopLegacy(cfg);
    backend = await startNew(cfg, newLog);
    if (stale) {
      const me = await sameSession(stale.user2, baseUrl).get('/api/auth/me');
      checks.add(
        'auth',
        'without TRUNCATE sessions: user2 session opened before the rollback, password reset since by the old backend',
        me.status === 200 ? 'expected' : me.status === 401 ? 'pass' : 'fail',
        me.status === 200
          ? 'still accepted: the old backend does not end new-backend sessions, hence the TRUNCATE step'
          : `GET /api/auth/me answered ${me.status}`,
      );
    }
    await backend.stop();
    backend = undefined;

    log('step 5: TRUNCATE sessions, then the new backend again');
    const before = await sessionRows(cfg);
    await withDb(cfg, (db) => db.query('TRUNCATE sessions'));
    checks.add('auth', 'TRUNCATE sessions on the stopped new backend', 'pass', `${before} row(s) removed`);
    backend = await startNew(cfg, newLog);

    await checks.run('auth', 'after TRUNCATE: sessions opened before the rollback are refused', async () => {
      if (!stale) return 'no session was kept from step 4';
      const answers = await Promise.all(
        [stale.user2, stale.admin].map(
          async (c) => (await sameSession(c, baseUrl).get('/api/auth/me')).status,
        ),
      );
      return answers.every((s) => s === 401) ? true : `GET /api/auth/me answered ${answers.join(', ')}`;
    });
    await checks.run(
      'auth',
      'after TRUNCATE: user2 signs in with the password the old backend reset, and TOTP',
      async () => {
        const client = new HttpClient(baseUrl);
        const result = await signIn(client, world.user2.username, rw.user2ResetPassword, rw.user2Totp);
        const answer = result.second ?? result.response;
        if (answer.status !== 200) return `sign-in answered ${answer.status}: ${short(answer.body)}`;
        const me = await client.get('/api/auth/me');
        return me.status === 200 ? true : `GET /api/auth/me answered ${me.status}`;
      },
    );
    await checks.run(
      'auth',
      'after TRUNCATE: the admin signs in again (TOTP written by the old backend)',
      async () => {
        const client = new HttpClient(baseUrl);
        const result = await signIn(client, world.admin.username, world.admin.password, world.admin.totp);
        const answer = result.second ?? result.response;
        return answer.status === 200 ? true : `sign-in answered ${answer.status}: ${short(answer.body)}`;
      },
    );
  } finally {
    await backend?.stop().catch(() => {});
  }
}
