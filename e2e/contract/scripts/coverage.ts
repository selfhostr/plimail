// Prints the coverage of the contract by the fixtures: `pnpm --filter @plimail/e2e-contract coverage`.
import * as contract from '@plimail/contract';
import { computeCoverage, formatReport } from '../src/coverage.ts';
import { exemptions } from '../src/coverage-allowlist.ts';
import { fixtureFiles } from '../src/fixtures/index.ts';
import { mergeFixtures } from '../src/plan.ts';
import { collectRoutes } from '../src/routes.ts';

const report = computeCoverage(
  collectRoutes(contract as Record<string, unknown>),
  mergeFixtures(fixtureFiles),
  exemptions,
);
process.stdout.write(`${formatReport(report)}\n`);
process.exit(report.gaps.length + report.staleExemptions.length > 0 ? 1 : 0);
