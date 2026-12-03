// The bundle budget: the gzip size of what the browser loads before the first screen (the entry script, the
// chunks it preloads, its stylesheets), against `bundle-budget.json`. Fails above the budget plus its
// tolerance, so that a dependency or an eager import that bloats the first load is a decision, not an accident.
//   node scripts/budget.ts            check dist/ (after `pnpm build`)
//   node scripts/budget.ts --update   write the current size as the new budget
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

export type Budget = { initialGzipBytes: number; tolerance: number };

/** The files `index.html` makes the browser load at once, as paths relative to the build directory. */
export function initialAssets(html: string): string[] {
  const found = new Set<string>();
  const tags = html.match(/<(script|link)\b[^>]*>/g) ?? [];
  for (const tag of tags) {
    const attr = (name: string) => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1];
    const url = tag.startsWith('<script') ? attr('src') : attr('href');
    const rel = attr('rel');
    const loads = tag.startsWith('<script')
      ? attr('type') === 'module'
      : rel === 'modulepreload' || rel === 'stylesheet';
    if (url && loads && !/^[a-z]+:\/\//i.test(url)) found.add(url.replace(/^\//, ''));
  }
  return [...found];
}

/** Null when within the budget, else what to print. */
export function overBudget(bytes: number, budget: Budget): string | null {
  const limit = Math.round(budget.initialGzipBytes * (1 + budget.tolerance));
  if (bytes <= limit) return null;
  return `the first load is ${bytes} bytes gzipped, over the budget of ${budget.initialGzipBytes} + ${Math.round(budget.tolerance * 100)} % = ${limit}. Split the code (a lazy route, a dynamic import), or raise the budget with \`node scripts/budget.ts --update\` and say why in the PR.`;
}

function main() {
  const root = join(import.meta.dirname, '..');
  const dist = join(root, 'dist');
  const budgetFile = join(root, 'bundle-budget.json');
  const files = initialAssets(readFileSync(join(dist, 'index.html'), 'utf8'));
  if (files.length === 0) throw new Error('index.html loads no script: is dist/ a build?');
  let total = 0;
  for (const file of files) {
    const gz = gzipSync(readFileSync(join(dist, file)), { level: 9 }).length;
    total += gz;
    console.log(`${String(gz).padStart(9)}  ${file}`);
  }
  console.log(`${String(total).padStart(9)}  first load, gzip`);
  const budget = JSON.parse(readFileSync(budgetFile, 'utf8')) as Budget;
  if (process.argv.includes('--update')) {
    writeFileSync(budgetFile, `${JSON.stringify({ ...budget, initialGzipBytes: total }, null, 2)}\n`);
    console.log(`budget set to ${total} bytes`);
    return;
  }
  const error = overBudget(total, budget);
  if (error) {
    console.error(error);
    process.exitCode = 1;
    return;
  }
  console.log(`within the budget of ${budget.initialGzipBytes} + ${Math.round(budget.tolerance * 100)} %`);
}

if (process.argv[1] === import.meta.filename) main();
