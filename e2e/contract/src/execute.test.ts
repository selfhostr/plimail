import type { RouteContract } from '@plimail/contract';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { readEnv } from './env.ts';
import { probeUnauthenticated, runCase } from './execute.ts';
import type { Ctx, FixtureCase } from './fixtures/types.ts';
import { HttpClient } from './http.ts';
import type { PlannedCase } from './plan.ts';

function fakeCtx(handler: (method: string, url: string, body: unknown) => Response): {
  ctx: Ctx;
  calls: string[];
} {
  const calls: string[] = [];
  const fetchImpl = async (url: string, init: RequestInit) => {
    calls.push(`${init.method} ${url}`);
    return handler(init.method ?? 'GET', url, init.body ? JSON.parse(String(init.body)) : undefined);
  };
  const ctx: Ctx = {
    env: readEnv({}),
    http: new HttpClient('http://b', fetchImpl),
    anonymous: () => new HttpClient('http://b', fetchImpl),
    signIn: async () => new HttpClient('http://b', fetchImpl),
    admin: { id: 1, username: 'a', password: 'p' },
    account: { id: 'acc', email: 'u1@lab' },
    runId: 'r1',
    store: new Map(),
  };
  return { ctx, calls };
}

const route: RouteContract = {
  id: 'mail.star',
  method: 'PATCH',
  path: '/api/mail/messages/:id/star',
  auth: 'session',
  body: z.object({ starred: z.boolean() }),
  responses: { 200: z.object({ ok: z.literal(true) }), 401: z.object({ error: z.string() }) },
  spec: 's',
};

const planned = (fixture: FixtureCase | null): PlannedCase => ({
  domain: 'mail',
  route,
  phase: 'write',
  title: route.id,
  fixture,
  auto: false,
});

describe('runCase', () => {
  it('resolves the fixture, calls the route and validates the answer', async () => {
    const { ctx, calls } = fakeCtx((_m, _u, body) =>
      Response.json({ ok: (body as { starred: boolean }).starred }),
    );
    const remembered: unknown[] = [];
    const result = await runCase(
      ctx,
      planned({
        params: (c) => ({ id: c.account.id }),
        body: { starred: true },
        after: (_c, body) => {
          remembered.push(body);
        },
      }),
    );
    expect(result).toMatchObject({ outcome: 'pass', status: 200 });
    expect(calls).toEqual(['PATCH http://b/api/mail/messages/acc/star']);
    expect(remembered).toEqual([{ ok: true }]);
  });

  it('fails without calling when the fixture breaks the request schema', async () => {
    const { ctx, calls } = fakeCtx(() => Response.json({ ok: true }));
    const result = await runCase(ctx, planned({ params: { id: 'x' }, body: { starred: 'yes' } }));
    expect(result.outcome).toBe('fail');
    expect(result.problems[0]).toMatch(/contract input/);
    expect(calls).toEqual([]);
  });

  it('reports todo, skip and harness errors without throwing', async () => {
    const { ctx } = fakeCtx(() => Response.json({ ok: true }));
    expect((await runCase(ctx, planned(null))).outcome).toBe('todo');
    expect((await runCase(ctx, planned({ skip: 'sends real mail' }))).outcome).toBe('skip');
    const broken = await runCase(ctx, planned({ body: { starred: true } }));
    expect(broken).toMatchObject({
      outcome: 'fail',
      problems: [expect.stringMatching(/missing path param :id/)],
    });
  });
});

describe('probeUnauthenticated', () => {
  it('calls without a cookie and wants a 401', async () => {
    const { ctx, calls } = fakeCtx(() => Response.json({ error: 'Not authenticated' }, { status: 401 }));
    expect(await probeUnauthenticated(ctx, route)).toEqual({ ok: true });
    expect(calls).toEqual(['PATCH http://b/api/mail/messages/1/star']);
  });
});
