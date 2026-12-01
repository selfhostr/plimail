import type { RouteContract } from '@plimail/contract';
import type { Ctx, FixtureCase, Resolvable } from './fixtures/types.ts';
import type { HttpResponse } from './http.ts';
import type { PlannedCase } from './plan.ts';
import { fillPath, pathParams } from './routes.ts';
import { type Check, checkInput, checkResponse, checkUnauthenticated } from './validate.ts';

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

export async function send(
  ctx: Ctx,
  route: RouteContract,
  fixture: FixtureCase,
): Promise<{ input: Check; response?: HttpResponse }> {
  const params = await resolve(fixture.params, ctx);
  const query = await resolve(fixture.query, ctx);
  const body = await resolve(fixture.body, ctx);
  const form = await resolve(fixture.form, ctx);
  const raw = await resolve(fixture.raw, ctx);
  const input = fixture.invalidInput
    ? ({ ok: true } as const)
    : checkInput(route, { params, query, body: raw ? raw.bytes : body });
  if (!input.ok) return { input };
  const client = fixture.client ? await fixture.client(ctx) : fixture.anonymous ? ctx.anonymous() : ctx.http;
  const response = await client.request(route.method, fillPath(route.path, params), {
    query,
    json: body,
    form,
    raw,
  });
  return { input, response };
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
    await fixture.after?.(ctx, response.body);
    return result(planned, 'pass', [], response.status);
  } catch (error) {
    return result(planned, 'fail', [
      `harness error: ${error instanceof Error ? error.message : String(error)}`,
    ]);
  }
}

/** Calls a session route without a cookie, with placeholder params and no body. */
export async function probeUnauthenticated(ctx: Ctx, route: RouteContract): Promise<Check> {
  const params = Object.fromEntries(pathParams(route.path).map((name) => [name, '1']));
  try {
    const response = await ctx.anonymous().request(route.method, fillPath(route.path, params));
    return checkUnauthenticated(route, response);
  } catch (error) {
    return {
      ok: false,
      problems: [`harness error: ${error instanceof Error ? error.message : String(error)}`],
    };
  }
}
