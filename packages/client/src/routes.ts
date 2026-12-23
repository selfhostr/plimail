// Every route of `@plimail/contract`, collected from its `*Routes` exports and typed by id. A route added
// to the contract is callable here with no change.

import type { RouteContract } from '@plimail/contract';
import * as contract from '@plimail/contract';

type Exports = typeof contract;

type RouteGroupName = {
  [K in keyof Exports]: K extends `${string}Routes`
    ? Exports[K] extends readonly RouteContract[]
      ? K
      : never
    : never;
}[keyof Exports];

export type AnyRoute = Exports[RouteGroupName][number];
export type RouteId = AnyRoute['id'];
export type RouteById<Id extends RouteId> = Extract<AnyRoute, { id: Id }>;

function collect(): Map<string, RouteContract> {
  const byId = new Map<string, RouteContract>();
  for (const [name, value] of Object.entries(contract)) {
    if (!name.endsWith('Routes') || !Array.isArray(value)) continue;
    for (const r of value as unknown as RouteContract[]) {
      if (byId.has(r.id)) throw new Error(`duplicate route id in the contract: ${r.id}`);
      byId.set(r.id, r);
    }
  }
  return byId;
}

const byId = collect();

/** The contract route with this id, e.g. `route('accounts.list')`. */
export function route<Id extends RouteId>(id: Id): RouteById<Id> {
  const r = byId.get(id);
  if (!r) throw new Error(`unknown route id: ${id}`);
  return r as RouteById<Id>;
}

export function allRoutes(): RouteContract[] {
  return [...byId.values()];
}
