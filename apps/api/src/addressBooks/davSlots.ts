// Remote DAV work per user (address books and tasks). Each request to a CardDAV or CalDAV server may buffer
// tens of MB of its answer (the caps of @plimail/carddav and @plimail/calendar), so the routes that talk to a
// server run at most DAV_PER_USER at a time for one user; the user's next one waits for a slot. Without it,
// parallel requests against a server that answers at the caps would exhaust the API's memory.
import type { RouteContract } from '@plimail/contract';
import type { AppDeps } from '../env.ts';
import { UserLimiter } from '../mail/imageProxy.ts';
import type { Api, RouteHandler, RouteOptions } from '../route.ts';

export const DAV_PER_USER = 2;

const limiters = new WeakMap<AppDeps, UserLimiter>();

/** The per-user DAV slots of one app, shared by the address book and task routes. */
export function davLimiter(deps: AppDeps): UserLimiter {
  let limiter = limiters.get(deps);
  if (!limiter) {
    limiter = new UserLimiter(DAV_PER_USER);
    limiters.set(deps, limiter);
  }
  return limiter;
}

/** `api.route`, with the handler run in one of the session user's DAV slots. */
export function davRoute(api: Api) {
  const limiter = davLimiter(api.deps);
  return <const C extends RouteContract>(contract: C, handler: RouteHandler<C>, opts?: RouteOptions): void =>
    api.route(contract, (c, input) => limiter.run(c.get('userId'), async () => handler(c, input)), opts);
}
