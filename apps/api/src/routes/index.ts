// One module per domain (`routes/<domain>.ts`), each registering the routes of its contract with
// `api.route(contract, handler)`. Keep this list sorted so parallel branches add lines, not conflicts.
import type { RouteModule } from '../route.ts';
import { registerAccountRoutes } from './accounts.ts';
<<<<<<< HEAD
import { registerCalendarRoutes } from './calendar.ts';
import { registerContactsRoutes } from './contacts.ts';
=======
import { registerAdminUserRoutes } from './adminUsers.ts';
import { registerAuthRoutes } from './auth.ts';
import { mailRoutes } from './mail.ts';
import { registerOidcRoutes } from './oidc.ts';
import { registerPasskeyRoutes } from './passkeys.ts';
>>>>>>> origin/main
import { registerPgpRoutes } from './pgp.ts';
import { registerSignatureRoutes } from './signatures.ts';
import { registerSystemRoutes } from './system.ts';
import { registerTotpRoutes } from './totp.ts';
import { registerV11EmptyRoutes } from './v11Empty.ts';

export const routeModules: RouteModule[] = [
  registerAccountRoutes,
<<<<<<< HEAD
  registerCalendarRoutes,
  registerContactsRoutes,
=======
  mailRoutes(),
  registerAdminUserRoutes,
  registerAuthRoutes,
  registerOidcRoutes,
  registerPasskeyRoutes,
>>>>>>> origin/main
  registerPgpRoutes,
  registerSignatureRoutes,
  registerSystemRoutes,
  registerTotpRoutes,
  registerV11EmptyRoutes,
];
