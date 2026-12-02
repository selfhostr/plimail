// `mock()` of handlers.ts for any route object, including the local copies of routes that are not in the
// contract yet (settings/kit/addressBooks.ts, the proposed routes of each section).
import type { RouteContract } from '@plimail/contract';
import { type DefaultBodyType, HttpResponse, http, type StrictRequest } from 'msw';

type Info = {
  params: Record<string, string | readonly string[] | undefined>;
  request: StrictRequest<DefaultBodyType>;
};

/** Answers `route` with what `resolve` returns: a body (200), or `{ status, body }` for another status. */
export function mockRoute(
  route: Pick<RouteContract, 'method' | 'path'>,
  resolve: (info: Info) => unknown | Promise<unknown>,
) {
  const method = route.method.toLowerCase() as 'get' | 'post' | 'put' | 'patch' | 'delete';
  return http[method](`*${route.path}`, async (info) => {
    const out = await resolve(info as Info);
    if (out instanceof Response) return out;
    return HttpResponse.json(out as never);
  });
}

/** An error answer in the contract's shape. */
export function fail(status: number, error: string, extra: Record<string, unknown> = {}) {
  return HttpResponse.json({ error, ...extra }, { status });
}

export async function body<T = Record<string, unknown>>(request: Request): Promise<T> {
  return (await request.json()) as T;
}
