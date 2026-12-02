// The contract differential: every case of the contract run sent to the old backend (CONTRACT_BASE_URL)
// and to the new one (CONTRACT_NEW_BASE_URL), one after the other, and the two answers compared by
// @plimail/e2e-diff with the allowlist of e2e/diff/explained.ts. A case fails when a difference is
// left unexplained. `pnpm --filter @plimail/e2e-contract test:diff`, or `pnpm diff:g2`. See e2e/README.md.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import * as contract from '@plimail/contract';
import { explained } from '@plimail/e2e-diff/explained';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bootstrap, seedRun } from '../src/bootstrap.ts';
import { DiffRecorder, LEGACY_OUTBOUND, type SideCall, toEntry, toFrames } from '../src/differential.ts';
import { readDiffEnv } from '../src/env.ts';
import { send } from '../src/execute.ts';
import { fixtureFiles } from '../src/fixtures/index.ts';
import type { Ctx } from '../src/fixtures/types.ts';
import { mergeFixtures, PHASES, type PlannedCase, plan, skippedRoutes } from '../src/plan.ts';
import { type AnyRoute, collectRoutes, fillPath, isDav, pathParams } from '../src/routes.ts';
import { WsCapture } from '../src/ws.ts';

const env = readDiffEnv();
const domains = collectRoutes(contract as Record<string, unknown>).filter(
  (d) => !env.legacy.domains || env.legacy.domains.includes(d.domain),
);
const fixtures = mergeFixtures(fixtureFiles);
const cases = plan(domains, fixtures, 'both');
const skipped = skippedRoutes(fixtures, 'both');
const wsLegacy = new WsCapture();
const wsNew = new WsCapture();
let legacy: Ctx | undefined;
let neu: Ctx | undefined;
let recorder: DiffRecorder | undefined;
const secrets = [env.legacy.adminPassword, env.new.adminPassword];

beforeAll(async () => {
  // One after the other: both may append to the same lab mailbox.
  // Each socket opens before its side's messages are appended: the old backend announces them (new_messages)
  // after it lists them, so a socket opened after the bootstrap caught them on one side only.
  // Both accounts exist before either side appends: a side added after the other's seed connected to a
  // fuller INBOX (more than the 20 newest), and its first sync then also announced a backfill (G2 run 7).
  legacy = await bootstrap(env.legacy, {
    beforeSeed: (http) => wsLegacy.open(env.legacy.baseUrl, http.jar.header()),
    deferSeed: true,
  });
  neu = await bootstrap(env.new, {
    beforeSeed: (http) => wsNew.open(env.new.baseUrl, http.jar.header()),
    deferSeed: true,
  });
  await seedRun(legacy);
  await seedRun(neu);
  // Both run ids on both sides: the two runs share the lab mailbox and Radicale, so each side also lists
  // what the other run planted (its calendar, its seeded messages).
  const runIds: [string, string][] = [
    [legacy.runId, '<run>'],
    [neu.runId, '<run>'],
  ];
  const newAliases: [string, string][] = [...runIds];
  if (env.new.mail.host !== env.legacy.mail.host) newAliases.push([env.new.mail.host, env.legacy.mail.host]);
  if (env.new.caldav.url !== env.legacy.caldav.url)
    newAliases.push([env.new.caldav.url, env.legacy.caldav.url]);
  recorder = new DiffRecorder(explained, { aliases: runIds }, { aliases: newAliases });
});

afterAll(() => {
  wsLegacy.close();
  wsNew.close();
  if (!recorder) return;
  const { markdown } = recorder.report({ legacy: env.legacy.baseUrl, new: env.new.baseUrl });
  process.stdout.write(`\n${markdown}\n`);
  if (env.reportFile) {
    mkdirSync(dirname(env.reportFile), { recursive: true });
    writeFileSync(env.reportFile, markdown);
  }
});

function ready(): { legacy: Ctx; neu: Ctx; recorder: DiffRecorder } {
  if (!legacy || !neu || !recorder) throw new Error('bootstrap failed, see the first error');
  return { legacy, neu, recorder };
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Sends one case to one backend, runs its hooks, and keeps the answer. Never throws. */
async function call(ctx: Ctx, planned: PlannedCase): Promise<SideCall> {
  const fixture = planned.fixture ?? {};
  try {
    await fixture.before?.(ctx);
    const { input, response, request } = await send(ctx, planned.route, fixture);
    if (!input.ok)
      return { error: `fixture does not match the contract input: ${input.problems.join('; ')}` };
    if (!response || !request) return { error: 'no response' };
    const wanted = fixture.expectStatus ? response.status === fixture.expectStatus : response.status < 400;
    // A failing hook only spoils later cases of this side, which then show up as differences.
    if (wanted) {
      try {
        await fixture.after?.(ctx, response.body);
      } catch {
        // ignored: see above
      }
    }
    return { request, response };
  } catch (error) {
    return { error: `harness error: ${message(error)}` };
  }
}

async function probe(ctx: Ctx, route: AnyRoute): Promise<SideCall> {
  const params = Object.fromEntries(pathParams(route.path).map((name) => [name, '1']));
  const path = fillPath(route.path, params);
  try {
    const response = await ctx.anonymous().request(route.method, path, { asText: isDav(route) });
    return { request: { path }, response };
  } catch (error) {
    return { request: { path }, error: `harness error: ${message(error)}` };
  }
}

function compare(
  route: AnyRoute,
  domain: string,
  title: string,
  a: SideCall | undefined,
  b: SideCall,
  note?: string,
) {
  const { recorder } = ready();
  const unexplained = recorder.add({
    domain,
    routeId: route.id,
    title,
    key: `${route.method} ${route.path}`,
    ...(a ? { legacy: toEntry(env.legacy.baseUrl, route.method, a, secrets) } : {}),
    new: toEntry(env.new.baseUrl, route.method, b, secrets),
    ...(note ? { note } : {}),
  });
  if (unexplained.length) {
    expect.fail(
      unexplained
        .map((d) => `${d.path} ${d.kind}: old ${JSON.stringify(d.legacy)} new ${JSON.stringify(d.new)}`)
        .join('\n'),
    );
  }
}

if (env.legacy.authProbe) {
  describe('without a session', () => {
    for (const { domain, routes } of domains) {
      for (const route of routes) {
        if ((route.auth !== 'session' && route.auth !== 'basic') || skipped.has(route.id)) continue;
        // Refused before any outbound call: safe on the old backend too, even for LEGACY_OUTBOUND routes.
        it(`${route.id} [no session]`, async () => {
          const { legacy, neu } = ready();
          compare(
            route,
            domain,
            `${route.id} [no session]`,
            await probe(legacy, route),
            await probe(neu, route),
          );
        });
      }
    }
  });
}

for (const phase of PHASES) {
  const inPhase = cases.filter((c) => c.phase === phase);
  if (inPhase.length === 0) continue;
  describe(phase, () => {
    for (const planned of inPhase) {
      const label = `${planned.title}  ${planned.route.method} ${planned.route.path}`;
      if (!planned.fixture) {
        it.todo(label);
        continue;
      }
      if (planned.fixture.skip) {
        it.skip(`${label} (${planned.fixture.skip})`);
        continue;
      }
      it(label, async () => {
        const { legacy, neu } = ready();
        const outbound = LEGACY_OUTBOUND.has(planned.route.id);
        const a = outbound ? undefined : await call(legacy, planned);
        const b = await call(neu, planned);
        compare(
          planned.route,
          planned.domain,
          planned.title,
          a,
          b,
          outbound ? 'reaches the internet from the old backend: new backend only' : undefined,
        );
      });
    }
  });
}

describe('websocket', () => {
  it('the events each backend sent during the run, by type', () => {
    const { recorder } = ready();
    const unexplained = recorder.frames(
      toFrames(wsLegacy.frames, env.legacy.baseUrl, secrets),
      toFrames(wsNew.frames, env.new.baseUrl, secrets),
    );
    if (unexplained.length) expect.fail(unexplained.map((d) => `${d.key} ${d.path} ${d.kind}`).join('\n'));
  });
});
