// The web names its routes by id (`route('mail.getMessage')`), and `route` looks them up in the list of every route of
// `@plimail/contract`: called as it is, it brings the schemas of the whole contract (administration, agenda, chat,
// passkeys...) to the first load, which also builds them all before the first screen. In a build each call is given the
// route groups that hold its id, imported by name: a group comes with the first chunk that calls it, one that nothing
// calls is in none, and a route nobody knows is an error of the build.
// The mocks keep the full list (their handlers may name any route), in the chunk they have to themselves.
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Plugin } from 'vite';

/** Route id → the export of the contract that holds it. */
export type RouteGroups = ReadonlyMap<string, string>;

/** Every `xRoutes` of the contract, read from the package itself: some ids are made up by a function. */
export async function routeGroups(contractSrc: string): Promise<RouteGroups> {
  const contract = (await import(pathToFileURL(join(contractSrc, 'index.ts')).href)) as object;
  const groups = new Map<string, string>();
  for (const [group, routes] of Object.entries(contract)) {
    if (!group.endsWith('Routes') || !Array.isArray(routes)) continue;
    for (const { id } of routes as { id: string }[]) groups.set(id, group);
  }
  return groups;
}

type Node = { type: string; start: number; end: number; [key: string]: unknown };
const isNode = (v: unknown): v is Node => typeof (v as Node | null)?.type === 'string';

function walk(node: Node, visit: (node: Node) => void): void {
  visit(node);
  for (const value of Object.values(node)) {
    for (const child of Array.isArray(value) ? value : [value]) if (isNode(child)) walk(child, visit);
  }
}

/** The groups an argument of `route` can name: a string, a choice of strings, or a template with a known start. */
function groupsOf(arg: Node, groups: RouteGroups): string[] {
  const out = new Set<string>();
  const add = (known: (id: string) => boolean, text: string) => {
    const hits = [...groups].filter(([id]) => known(id));
    if (hits.length === 0) throw new Error(`no route of the contract is named ${text}`);
    for (const [, group] of hits) out.add(group);
  };
  const read = (node: Node): void => {
    if (node.type === 'Literal' && typeof node.value === 'string') {
      const id = node.value;
      add((known) => known === id, id);
    } else if (node.type === 'ConditionalExpression') {
      read(node.consequent as Node);
      read(node.alternate as Node);
    } else if (node.type === 'TemplateLiteral') {
      const start = (node.quasis as { value: { cooked: string } }[])[0]?.value.cooked ?? '';
      if (!start.includes('.')) throw new Error('the id given to route() must start with its group');
      add((known) => known.startsWith(start), `${start}...`);
    } else throw new Error('the id given to route() cannot be read from the source');
  };
  read(arg);
  return [...out];
}

/** `code` with its calls of the client's `route` turned to `routeIn`, or null when it has none. */
export function nameRoutes(code: string, program: Node, groups: RouteGroups): string | null {
  let local: string | undefined;
  for (const node of program.body as Node[]) {
    if (node.type !== 'ImportDeclaration' || (node.source as Node).value !== '@plimail/client') continue;
    for (const s of node.specifiers as { imported?: { name?: string }; local: { name: string } }[])
      if (s.imported?.name === 'route') local = s.local.name;
  }
  if (!local) return null;
  const calls: { callee: Node; arg: Node; groups: string[] }[] = [];
  walk(program, (node) => {
    if (node.type !== 'CallExpression') return;
    const callee = node.callee as Node;
    const [arg] = node.arguments as Node[];
    if (callee.type !== 'Identifier' || callee.name !== local || !arg) return;
    calls.push({ callee, arg, groups: groupsOf(arg, groups) });
  });
  if (calls.length === 0) return null;
  let out = code;
  for (const call of calls.sort((a, b) => b.callee.start - a.callee.start)) {
    const list = call.groups.map((g) => `__${g}`).join(', ');
    out = `${out.slice(0, call.callee.start)}__routeIn${out.slice(call.callee.end, call.arg.start)}[${list}], ${out.slice(call.arg.start)}`;
  }
  const names = [...new Set(calls.flatMap((c) => c.groups))].sort().map((g) => `${g} as __${g}`);
  // At the end, so that every line keeps its number.
  return `${out}\nimport { routeIn as __routeIn } from '/src/app/routeIn.ts';\nimport { ${names.join(', ')} } from '@plimail/contract';\n`;
}

export function webRoutes(contractSrc: string): Plugin {
  let groups: RouteGroups = new Map();
  return {
    name: 'plimail-web-routes',
    apply: 'build',
    enforce: 'pre',
    async buildStart() {
      groups = await routeGroups(contractSrc);
    },
    transform(code, id) {
      const path = id.replaceAll('\\', '/');
      // Its list is made when the module is read: without a caller of `route` it must go.
      if (path.endsWith('/packages/client/src/routes.ts'))
        return { code, map: null, moduleSideEffects: false };
      if (!/\/apps\/web\/src\/(?!mocks\/).+\.tsx?$/.test(path) || !code.includes('route(')) return null;
      const program = this.parse(code, { lang: path.endsWith('x') ? 'tsx' : 'ts' });
      const named = nameRoutes(code, program as unknown as Node, groups);
      return named === null ? null : { code: named, map: null };
    },
  };
}
