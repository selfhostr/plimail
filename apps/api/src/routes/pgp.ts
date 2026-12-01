// The two PGP routes that V1 really implements (the password change needs them): specs/api/v1-1-empty.md#pgpkdf
// and #pgpverifypassword. Every other PGP route is the empty answer of routes/v11Empty.ts.
import { v11EmptyRoutes } from '@plimail/contract';
import { clientAddress } from '../clientAddress.ts';
import type { Api } from '../route.ts';

function pick<const Id extends string>(id: Id) {
  const route = v11EmptyRoutes.find((r) => r.id === id);
  if (!route) throw new Error(`${id} must be in v11EmptyRoutes`);
  return route as Extract<(typeof v11EmptyRoutes)[number], { id: Id }>;
}

const kdf = pick('pgp.kdf');
const verify = pick('pgp.verifyPassword');

export const PGP_IMPLEMENTED_IDS: ReadonlySet<string> = new Set([kdf.id, verify.id]);

export function registerPgpRoutes(api: Api): void {
  const { pgp, passwords, config } = api.deps;

  api.route(kdf, async (c) => {
    const salt = await pgp.getOrCreateSalt(c.get('userId'));
    c.header('Cache-Control', 'no-store');
    return c.json({ salt }, 200);
  });

  api.route(
    verify,
    async (c, { body }) => {
      const check = await passwords.verify(
        c.get('userId'),
        body.password,
        clientAddress(c, config.trustProxy),
      );
      if (check.status === 'limited') {
        c.header('Retry-After', String(check.retryAfterSeconds));
        return c.json({ error: 'Too many attempts. Try again later.', code: 'rate_limited' as const }, 429);
      }
      return c.json({ ok: check.ok, hasPassword: check.hasPassword }, 200);
    },
    { onInvalid: (c) => c.json({ error: 'password is required' }, 400) },
  );
}
