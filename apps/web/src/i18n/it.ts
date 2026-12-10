// Italian, complete. Each `X.it.ts` next to a strings module `X.ts` exports one tree per tree of `X.ts`, under the
// same name; this file files them under the namespace the French tree was registered with, so `core.ts` can load
// the whole language as one chunk. A missing tree or key is a compile error (`Shape`) and a failing test.
import { namespaceOf } from './core.ts';

const frModules = import.meta.glob<Record<string, object>>(
  '../**/{strings,moreStrings,accountStrings,readerStrings,copy,extra}.ts',
  {
    eager: true,
  },
);
const ownModules = import.meta.glob<Record<string, object>>('../**/*.it.ts', { eager: true });

const trees: Record<string, object> = {};
for (const [path, mod] of Object.entries(ownModules)) {
  const fr = frModules[path.replace(/\.it\.ts$/, '.ts')];
  if (!fr) throw new Error(`${path}: no French module next to it`);
  for (const [name, tree] of Object.entries(mod)) {
    const view = fr[name];
    const ns = view && namespaceOf(view);
    // `part1`, `part2`: pieces a larger English tree is assembled from, not trees of their own.
    if (!ns) continue;
    trees[ns] = tree;
  }
}

export default trees as Record<string, { [key: string]: unknown }>;
