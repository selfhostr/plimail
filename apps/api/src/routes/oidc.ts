// Single sign-on is V1.1 (specs/api/auth.md#single-sign-on-oidc-in-v1): the API routes the frontend
// still calls answer empty. The browser redirects (`oidc.start`, `oidc.callback`) are in v11Empty.ts.
import { authRoutes } from '@plimail/contract';
import type { Api } from '../route.ts';
import { byId, loose } from './helpers.ts';

export function registerOidcRoutes(api: Api): void {
  const R = byId(authRoutes);
  api.route(R['oidc.providers'], (c) => c.json({ providers: [] }));
  api.route(R['oidc.identities'], (c) => c.json({ identities: [] }));
  api.route(loose(R['oidc.linkConfirm']), (c) =>
    c.json({ error: 'Single sign-on is not available on this server.' }, 400),
  );
  api.route(R['oidc.unlinkIdentity'], (c) => c.json({ error: 'Identity not found' }, 404));
}
