// Every `/api` route of the contract, by id and grouped (`routes.mail.listMessages`). Typed straight from
// the zod routes: adding a route to a `*Routes` export of the contract makes it callable here, unchanged.
import {
  accountsRoutes,
  adminRoutes,
  authRoutes,
  blockListRoutes,
  calendarRoutes,
  contactsRoutes,
  mailActionsRoutes,
  mailReadRoutes,
  mailSendRoutes,
  type RouteContract,
  rulesRoutes,
  signaturesRoutes,
  systemRoutes,
  v11EmptyRoutes,
} from '@plimail/contract';

/** Every route list the contract exports. `routes.test.ts` fails when the contract adds one not listed here. */
export const routeLists = {
  accountsRoutes,
  adminRoutes,
  authRoutes,
  blockListRoutes,
  calendarRoutes,
  contactsRoutes,
  mailActionsRoutes,
  mailReadRoutes,
  mailSendRoutes,
  rulesRoutes,
  signaturesRoutes,
  systemRoutes,
  v11EmptyRoutes,
} as const;

/** Any route of the contract, as a union of the literal route objects. */
export type AnyRoute = (typeof routeLists)[keyof typeof routeLists][number];
export type RouteId = AnyRoute['id'];
export type RouteOf<Id extends RouteId> = Extract<AnyRoute, { id: Id }>;

type GroupOf<Id> = Id extends `${infer G}.${string}` ? G : never;
type NameOf<Id, G extends string> = Id extends `${G}.${infer N}` ? N : never;

/** `routes.mail.listMessages`: the route objects by group and name, from their ids. */
export type RouteTree = {
  [G in GroupOf<RouteId>]: { [N in NameOf<RouteId, G>]: RouteOf<`${G}.${N}` & RouteId> };
};

const all: readonly RouteContract[] = Object.values(routeLists).flat();

export const routeById: { readonly [Id in RouteId]: RouteOf<Id> } = Object.fromEntries(
  all.map((r) => [r.id, r]),
) as never;

export const routes: RouteTree = (() => {
  const tree: Record<string, Record<string, RouteContract>> = {};
  for (const r of all) {
    const dot = r.id.indexOf('.');
    const group = r.id.slice(0, dot);
    const name = r.id.slice(dot + 1);
    tree[group] ??= {};
    (tree[group] as Record<string, RouteContract>)[name] = r;
  }
  return tree as never;
})();
