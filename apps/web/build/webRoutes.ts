// The web collects every route of `@plimail/contract` at startup (packages/client/src/routes.ts walks the whole
// namespace), so each route group's schemas weigh on the first load, called or not. Four groups are never
// called from the browser: the AI routes (the chat streams through its own fetch, the rest has no screen yet), the web
// push registration done by the service worker side, the category sources, and WebDAV. In the real web build the
// registry is built from the named groups only, so that those modules, imported by nothing else, leave the bundle.
// The mock build keeps the full registry (its handlers may name any route), and so do the tests.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Plugin } from 'vite';

/** Route groups no code of the web calls: `webRoutes.test.ts` fails when one is. */
export const UNCALLED_GROUPS = ['aiRoutes', 'pushRoutes', 'categoriesRoutes', 'davRoutes', 'botApiRoutes'];

const NAMESPACE_IMPORT = "import * as contract from '@plimail/contract';";

/** Every `export const xRoutes` of the contract package, from its sources. */
export function routeGroups(contractSrc: string): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (/\.ts$/.test(entry.name) && !/\.test\.ts$/.test(entry.name)) {
        for (const m of readFileSync(path, 'utf8').matchAll(/^export const (\w+Routes)\b/gm))
          out.push(m[1] as string);
      }
    }
  };
  walk(contractSrc);
  return out.sort();
}

/** `routes.ts` of the client, its namespace import replaced by the named groups. */
export function namedRegistry(code: string, groups: readonly string[]): string {
  if (!code.includes(NAMESPACE_IMPORT)) {
    throw new Error(
      'packages/client/src/routes.ts changed: apps/web/build/webRoutes.ts no longer finds its import',
    );
  }
  const kept = groups.filter((g) => !UNCALLED_GROUPS.includes(g));
  const named = `import { ${kept.join(', ')} } from '@plimail/contract';\nconst contract: Record<string, unknown> = { ${kept.join(', ')} };`;
  return code.replace(NAMESPACE_IMPORT, named);
}

export function webRoutes(contractSrc: string): Plugin {
  const groups = routeGroups(contractSrc);
  return {
    name: 'plimail-web-routes',
    apply: 'build',
    enforce: 'pre',
    transform(code, id) {
      if (!id.replaceAll('\\', '/').endsWith('/packages/client/src/routes.ts')) return null;
      return { code: namedRegistry(code, groups), map: null };
    },
  };
}
