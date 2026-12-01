// One module per domain (`routes/<domain>.ts`), each registering the routes of its contract with
// `api.route(contract, handler)`. Keep this list sorted so parallel branches add lines, not conflicts.
import type { RouteModule } from '../route.ts';
import { registerCalendarRoutes } from './calendar.ts';
import { registerContactsRoutes } from './contacts.ts';

export const routeModules: RouteModule[] = [registerCalendarRoutes, registerContactsRoutes];
