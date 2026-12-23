// The security log of what an administrator does to an account, with the administrator's current username.
import type { AppDeps } from '../env.ts';
import type { Ctx } from '../routes/helpers.ts';
import { logAuthEvent } from './events.ts';
import { clientIp } from './http.ts';

export async function logAdminChange(
  deps: AppDeps,
  c: Ctx,
  type: string,
  target: { id: string | null; username: string },
  more: { detail?: string | null; success?: boolean } = {},
): Promise<void> {
  const actor = await deps.db
    .selectFrom('users')
    .select('username')
    .where('id', '=', c.get('userId'))
    .executeTakeFirst()
    .catch(() => undefined);
  await logAuthEvent(deps.db, deps.log, type, {
    username: target.username,
    userId: target.id,
    actorUsername: actor?.username ?? c.get('session').data.username ?? null,
    ip: clientIp(c),
    success: more.success ?? true,
    detail: more.detail ?? null,
  });
}
