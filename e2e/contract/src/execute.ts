import type { Ctx, FixtureCase, Resolvable } from './fixtures/types.ts';
import type { HttpResponse, QueryValue } from './http.ts';
import type { PlannedCase } from './plan.ts';
import { type AnyRoute, fillPath, isDav, pathParams } from './routes.ts';
import {
  type Check,
  checkInput,
  checkResponse,
  checkResponseHeaders,
  checkUnauthenticated,
} from './validate.ts';

export type Outcome = 'pass' | 'fail' | 'todo' | 'skip';

export type CaseResult = {
  domain: string;
  id: string;
  title: string;
  method: string;
  path: string;
  outcome: Outcome;
  status?: number;
  problems: string[];
};

export function basicAuth(username: string, password: string): string {
  return `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`;
}

async function resolve<T>(value: Resolvable<T> | undefined, ctx: Ctx): Promise<T | undefined> {
  return typeof value === 'function' ? await (value as (ctx: Ctx) => T | Promise<T>)(ctx) : value;
}

function result(
  planned: PlannedCase,
  outcome: Outcome,
  problems: string[] = [],
  status?: number,
): CaseResult {
  return {
    domain: planned.domain,
    id: planned.route.id,
    title: planned.title,
    method: planned.route.method,
    path: planned.route.path,
    outcome,
    status,
    problems,
  };
}

/** What was sent, once the fixture's values are resolved (the differential records it). */
export type SentRequest = { path: string; query?: Record<string, QueryValue>; body?: unknown };

export async function send(
  ctx: Ctx,
  route: AnyRoute,
  fixture: FixtureCase,
): Promise<{ input: Check; response?: HttpResponse; request?: SentRequest }> {
  const params = await resolve(fixture.params, ctx);
  const query = await resolve(fixture.query, ctx);
  const body = await resolve(fixture.body, ctx);
  const form = await resolve(fixture.form, ctx);
  const raw = await resolve(fixture.raw, ctx);
  const headers = await resolve(fixture.headers, ctx);
  const input = fixture.invalidInput
    ? ({ ok: true } as const)
    : checkInput(route, { params, query, headers, body: raw ? raw.bytes : body });
  if (!input.ok) return { input };
  const client = fixture.client ? await fixture.client(ctx) : fixture.anonymous ? ctx.anonymous() : ctx.http;
  const path = fillPath(route.path, params);
  if (isDav(route)) {
    // WebDAV: text bodies both ways, Basic auth with the admin's password (unless anonymous).
    const davHeaders: Record<string, string> = { ...headers };
    if (!fixture.anonymous) davHeaders.authorization = basicAuth(ctx.admin.username, ctx.admin.password);
    const text = typeof body === 'string' ? body : undefined;
    const type = route.method === 'PUT' ? 'text/vcard; charset=utf-8' : 'application/xml; charset=utf-8';
    const response = await client.request(route.method, path, {
      headers: davHeaders,
      raw: text === undefined ? undefined : { bytes: new TextEncoder().encode(text), type },
      asText: true,
    });
    return { input, response, request: { path, body: text } };
  }
  const response = await client.request(route.method, path, { query, json: body, form, raw, headers });
  return { input, response, request: { path, query, body: form || raw ? undefined : body } };
}

/** Runs one planned case and says how it went. Never throws. */
export async function runCase(ctx: Ctx, planned: PlannedCase): Promise<CaseResult> {
  const { fixture, route } = planned;
  if (!fixture) return result(planned, 'todo', ['no fixture: add one in e2e/contract/src/fixtures/']);
  if (fixture.skip) return result(planned, 'skip', [fixture.skip]);
  try {
    await fixture.before?.(ctx);
    const { input, response } = await send(ctx, route, fixture);
    if (!input.ok)
      return result(planned, 'fail', ['fixture does not match the contract input:', ...input.problems]);
    if (!response) throw new Error('no response');
    const check = checkResponse(route, response, fixture.expectStatus);
    if (!check.ok) return result(planned, 'fail', check.problems, response.status);
    const headerCheck = checkResponseHeaders(route, response);
    if (!headerCheck.ok) return result(planned, 'fail', headerCheck.problems, response.status);
    await fixture.after?.(ctx, response.body);
    return result(planned, 'pass', [], response.status);
  } catch (error) {
    return result(planned, 'fail', [
      `harness error: ${error instanceof Error ? error.message : String(error)}`,
    ]);
  }
}

/** Calls a session route without a cookie, with placeholder params and no body. */
export async function probeUnauthenticated(ctx: Ctx, route: AnyRoute): Promise<Check> {
  const params = Object.fromEntries(pathParams(route.path).map((name) => [name, '1']));
  try {
    const response = await ctx
      .anonymous()
      .request(route.method, fillPath(route.path, params), { asText: isDav(route) });
    return checkUnauthenticated(route, response);
  } catch (error) {
    return {
      ok: false,
      problems: [`harness error: ${error instanceof Error ? error.message : String(error)}`],
    };
  }
}
