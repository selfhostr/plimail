// The contract run: every route of @plimail/contract against CONTRACT_BASE_URL, then the WebSocket events
// seen meanwhile. `pnpm test:contract` from the root. Needs a backend and the mail lab: e2e/README.md.
import { writeFileSync } from 'node:fs';
import * as contract from '@plimail/contract';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bootstrap } from '../src/bootstrap.ts';
import { wsGaps } from '../src/coverage.ts';
import { wsExemptions } from '../src/coverage-allowlist.ts';
import { readEnv } from '../src/env.ts';
import { type CaseResult, probeUnauthenticated, runCase } from '../src/execute.ts';
import { fixtureFiles } from '../src/fixtures/index.ts';
import type { Ctx } from '../src/fixtures/types.ts';
import { mergeFixtures, PHASES, plan, skippedRoutes, unknownFixtureIds } from '../src/plan.ts';
import { summaryTable } from '../src/report.ts';
import { collectRoutes } from '../src/routes.ts';
import { findWsValidator, validateFrames, WsCapture } from '../src/ws.ts';

const env = readEnv();
const exports = contract as Record<string, unknown>;
const domains = collectRoutes(exports).filter((d) => !env.domains || env.domains.includes(d.domain));
const fixtures = mergeFixtures(fixtureFiles);
const cases = plan(domains, fixtures, env.target).filter(
  (c) => !env.skip.includes(c.route.id) && !env.skip.includes(c.title),
);
const skipped = skippedRoutes(fixtures, env.target);
const wsValidator = findWsValidator(exports);
const results: CaseResult[] = [];
const ws = new WsCapture();
let wsSeen: Record<string, number> = {};
let ctx: Ctx | undefined;

beforeAll(async () => {
  // The socket opens before the run's messages are appended, so their announcement is checked too.
  ctx = await bootstrap(env, {
    beforeSeed: async (http) => {
      await ws.open(env.baseUrl, http.jar.header());
      await ws.waitFor('connected');
      ws.send({ type: 'ping' });
      // A page that shows the notifications itself: the announcement of the seeded mail comes as `push` too.
      ws.send({ type: 'activity', visible: false, notify: true });
    },
  });
});

afterAll(() => {
  ws.close();
  const table = summaryTable(results);
  // Straight to stdout: vitest's default reporter hides console output of passing tests.
  process.stdout.write(
    `\nContract run against ${env.baseUrl}\n\n${table}\n\nWebSocket events: ${JSON.stringify(wsSeen)}\n`,
  );
  if (env.reportFile) {
    writeFileSync(
      env.reportFile,
      `${JSON.stringify({ baseUrl: env.baseUrl, table, results, wsEvents: wsSeen }, null, 2)}\n`,
    );
  }
});

function requireCtx(): Ctx {
  if (!ctx) throw new Error('bootstrap failed, see the first error');
  return ctx;
}

it('every fixture names a route of the contract', () => {
  expect(unknownFixtureIds(collectRoutes(exports), fixtures)).toEqual([]);
});

const sessionRoutes = domains.flatMap((d) =>
  d.routes.filter((r) => (r.auth === 'session' || r.auth === 'basic') && !skipped.has(r.id)),
);
if (env.authProbe && sessionRoutes.length > 0) {
  describe('without a session', () => {
    for (const route of sessionRoutes) {
      it(`${route.id} is refused with 401`, async () => {
        const check = await probeUnauthenticated(requireCtx(), route);
        if (!check.ok) expect.fail(check.problems.join('\n'));
      });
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
        results.push({
          domain: planned.domain,
          id: planned.route.id,
          title: planned.title,
          method: planned.route.method,
          path: planned.route.path,
          outcome: 'todo',
          problems: ['no fixture'],
        });
        it.todo(label);
        continue;
      }
      if (planned.fixture.skip) {
        results.push({
          domain: planned.domain,
          id: planned.route.id,
          title: planned.title,
          method: planned.route.method,
          path: planned.route.path,
          outcome: 'skip',
          problems: [planned.fixture.skip],
        });
        it.skip(`${label} (${planned.fixture.skip})`);
        continue;
      }
      it(label, async () => {
        const result = await runCase(requireCtx(), planned);
        results.push(result);
        if (result.outcome === 'fail') expect.fail(result.problems.join('\n'));
      });
    }
  });
}

describe('websocket', () => {
  if (!wsValidator) {
    it.todo('events: @plimail/contract exports no WsServerEvent / wsEvents schema yet');
    return;
  }
  it(`every event received during the run matches ${wsValidator.source}`, () => {
    const report = validateFrames(ws.frames, wsValidator);
    wsSeen = report.byType;
    // Logout closes the socket on purpose, so a close is reported, not failed.
    if (ws.errors.length) console.warn(`WebSocket: ${ws.errors.join('; ')}`);
    expect(report.total).toBeGreaterThan(0);
    if (report.problems.length) expect.fail(report.problems.join('\n'));
  });
  // Off by default: the fake engine of CI pushes nothing but `connected`. Turn it on against the real engine.
  it.skipIf(process.env.CONTRACT_WS_COVERAGE !== '1')(
    'every event the backend sends in V1 was seen at least once',
    () => {
      const { missing, stale } = wsGaps(wsSeen, wsExemptions);
      if (missing.length || stale.length) {
        expect.fail(
          [...missing.map((t) => `never seen: ${t}`), ...stale.map((t) => `stale exemption: ${t}`)].join(
            '\n',
          ),
        );
      }
    },
  );
});
