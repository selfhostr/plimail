// One module per domain (`routes/<domain>.ts`), each registering the routes of its contract with
// `api.route(contract, handler)`. Keep this list sorted so parallel branches add lines, not conflicts.
import type { RouteModule } from '../route.ts';
import { registerAccountRoutes } from './accounts.ts';
import { mailRoutes } from './mail.ts';
import { registerMailSendRoutes } from './mail-send.ts';
import { registerPgpRoutes } from './pgp.ts';
import { registerSignatureRoutes } from './signatures.ts';
import { registerSystemRoutes } from './system.ts';
import { registerV11EmptyRoutes } from './v11Empty.ts';

export const routeModules: RouteModule[] = [
  registerAccountRoutes,
  mailRoutes(),
  registerMailSendRoutes,
  registerPgpRoutes,
  registerSignatureRoutes,
  registerSystemRoutes,
  registerV11EmptyRoutes,
];
