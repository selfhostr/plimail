// `route('mail.getMessage')` as the build writes it (`build/webRoutes.ts`): the route looked up in the groups of the
// contract that hold it, imported by name. The list of every route is then in no chunk, and each group is loaded with
// the first code that calls it. The sources never call this themselves.
import type { RouteContract } from '@plimail/contract';

const found = new Map<string, RouteContract>();

export function routeIn(groups: readonly (readonly RouteContract[])[], id: string): RouteContract {
  let r = found.get(id);
  if (!r) {
    for (const group of groups) r ??= group.find((g) => g.id === id);
    if (!r) throw new Error(`unknown route id: ${id}`);
    found.set(id, r);
  }
  return r;
}
