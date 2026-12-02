// Rewrites src/coverage-baseline.ts from the gaps that nothing else exempts: the debt, to be paid down.
import { writeFileSync } from 'node:fs';
import * as contract from '@plimail/contract';
import { computeCoverage } from '../src/coverage.ts';
import { exemptions } from '../src/coverage-allowlist.ts';
import { fixtureFiles } from '../src/fixtures/index.ts';
import { mergeFixtures } from '../src/plan.ts';
import { collectRoutes } from '../src/routes.ts';

const REASON = 'not written yet (debt of 2026-12-02): add a fixture and delete this line';
const justified = exemptions.filter((e) => e.reason !== REASON);
const report = computeCoverage(
  collectRoutes(contract as Record<string, unknown>),
  mergeFixtures(fixtureFiles),
  justified,
);
const lines = report.gaps.map(
  (g) => `  { route: '${g.route}', want: ${g.want === 'success' ? "'success'" : g.want}, reason: REASON },`,
);
writeFileSync(
  new URL('../src/coverage-baseline.ts', import.meta.url),
  `import type { Exemption } from './coverage.ts';

const REASON = 'not written yet (debt of 2026-12-02): add a fixture and delete this line';

/** Gaps that are only not written yet. \`pnpm --filter @plimail/e2e-contract coverage\` fails when one is covered. */
export const baseline: readonly Exemption[] = [
${lines.join('\n')}
];
`,
);
