// The texts of English, German and Italian in two files each: `first`, what the first load and an open mail can show,
// and `rest`, that of the screens fetched later. The first screen waits for the first one only. Which text belongs
// where is read from the imports of the sources, from `src/main.tsx` on: nobody keeps a list.
//
// `virtual:texts/<language>-<part>` gives the trees of `X.<language>.ts` under the namespace its French `X.ts`
// registers them with. What is imported later (`import('./Screen.tsx')`) and shows texts of the rest comes with them
// (`lateTexts`), so that no screen is ever drawn before its own.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { type Plugin, parseSync } from 'vite';

const PREFIX = 'virtual:texts/';
/** The whole trees, not in `catalogues/`: a flat catalogue is one small file. */
export const TREE_LANGUAGES = ['en', 'de', 'it'] as const;
export type Part = 'first' | 'rest';

type Node = { type: string; start: number; end: number; [key: string]: unknown };
const isNode = (v: unknown): v is Node => typeof (v as Node | null)?.type === 'string';

function walk(node: Node, visit: (node: Node) => void): void {
  visit(node);
  for (const value of Object.values(node)) {
    for (const child of Array.isArray(value) ? value : [value]) if (isNode(child)) walk(child, visit);
  }
}

const parse = (file: string, code = readFileSync(file, 'utf8')): Node =>
  parseSync(file, code).program as unknown as Node;

const relative = (source: unknown): string | null => {
  const path = (source as { value?: unknown } | null)?.value;
  return typeof path === 'string' && /^\.\.?\/.+\.tsx?$/.test(path) ? path : null;
};

function importsOf(file: string): string[] {
  const out: string[] = [];
  for (const node of parse(file).body as Node[]) {
    if (!/^(?:Import|ExportNamed|ExportAll)Declaration$/.test(node.type)) continue;
    if (node.importKind === 'type' || node.exportKind === 'type') continue;
    const path = relative(node.source);
    if (path) out.push(resolve(dirname(file), path));
  }
  return out;
}

/** The modules `entries` bring with them: their imports, theirs, and so on, without what is imported later. */
export function broughtBy(entries: readonly string[], known = new Map<string, string[]>()): Set<string> {
  const seen = new Set<string>();
  const todo = [...entries];
  for (let file = todo.pop(); file !== undefined; file = todo.pop()) {
    if (seen.has(file) || !existsSync(file)) continue;
    seen.add(file);
    let imports = known.get(file);
    if (!imports) {
      imports = importsOf(file);
      known.set(file, imports);
    }
    todo.push(...imports);
  }
  return seen;
}

/** A mail is opened within seconds of the start: what it says is in the first file, and waits for nothing. */
export const firstEntries = (src: string): string[] => [
  join(src, 'main.tsx'),
  join(src, 'screens/mail/ReadingPane.tsx'),
];

/** The exported trees of a French strings module, by name, with their namespaces. */
export function namespacesOf(file: string, code?: string): Map<string, string> {
  const byName = new Map<string, string>();
  const aliases: [string, string][] = [];
  walk(parse(file, code), (node) => {
    if (node.type === 'VariableDeclarator') {
      const init = node.init as Node | null;
      const [ns] = init?.type === 'CallExpression' ? (init.arguments as { value?: unknown }[]) : [];
      if ((init?.callee as { name?: string } | undefined)?.name === 'defineStrings')
        byName.set((node.id as unknown as { name: string }).name, String(ns?.value));
    } else if (
      node.type === 'CallExpression' &&
      (node.callee as { name?: string }).name === 'shareNamespace'
    ) {
      const [alias, view] = node.arguments as { name: string }[];
      if (alias && view) aliases.push([alias.name, view.name]);
    }
  });
  for (const [alias, view] of aliases) {
    const ns = byName.get(view);
    if (ns) byName.set(alias, ns);
  }
  return byName;
}

/** The code of one part of a language: `{ [namespace]: tree }`. */
export function textsModule(src: string, language: string, part: Part, first: ReadonlySet<string>): string {
  const imports: string[] = [];
  const entries: string[] = [];
  const suffix = `.${language}.ts`;
  for (const name of (readdirSync(src, { recursive: true }) as string[]).sort()) {
    if (!name.endsWith(suffix)) continue;
    const file = join(src, name);
    const french = `${file.slice(0, -suffix.length)}.ts`;
    // `strings.en.part1.ts` and the like are pieces of a tree, imported by it.
    if (!existsSync(french)) throw new Error(`${name}: no French module next to it`);
    if (first.has(french) !== (part === 'first')) continue;
    const namespaces = namespacesOf(french);
    for (const node of parse(file).body as Node[]) {
      const declared = (node.declaration as { declarations?: { id: { name: string } }[] } | null)
        ?.declarations;
      for (const { id } of declared ?? []) {
        const ns = namespaces.get(id.name);
        if (!ns) continue;
        const local = `t${entries.length}`;
        imports.push(`import { ${id.name} as ${local} } from ${JSON.stringify(file)};`);
        entries.push(`${JSON.stringify(ns)}: ${local}`);
      }
    }
  }
  return `${imports.join('\n')}\nexport default { ${entries.join(', ')} };\n`;
}

type Chunks = Record<
  string,
  { type: string; fileName: string; facadeModuleId?: string | null; imports?: string[] }
>;

/** Each file of texts by name (`de-first`, `de-rest`, `es`): its address, then those of what only it imports. */
export function textFiles(bundle: Chunks): Record<string, string[]> {
  const closure = (file: string, seen = new Set<string>()): Set<string> => {
    if (seen.has(file)) return seen;
    seen.add(file);
    for (const next of bundle[file]?.imports ?? []) closure(next, seen);
    return seen;
  };
  const chunks = Object.values(bundle).filter((c) => c.type === 'chunk');
  const app = chunks.find((c) => c.facadeModuleId?.endsWith('/index.html'));
  const started = app ? closure(app.fileName) : new Set<string>();
  const out: Record<string, string[]> = {};
  for (const { fileName, facadeModuleId } of chunks) {
    const id = facadeModuleId ?? '';
    const name =
      /virtual:texts\/(\w+-(?:first|rest))$/.exec(id)?.[1] ??
      /\/i18n\/catalogues\/([\w-]+)\.json$/.exec(id)?.[1];
    if (name) out[name] = [...closure(fileName)].filter((f) => !started.has(f)).map((f) => `/${f}`);
  }
  return out;
}

/** Serves `virtual:texts/...`, and names the files in the page: `theme-init.js` fetches them beside the app's code. */
export function texts(src: string): Plugin {
  let first: Set<string> | undefined;
  return {
    name: 'plimail-texts',
    buildStart() {
      first = undefined;
    },
    resolveId: (id) => (id.startsWith(PREFIX) ? `\0${id}` : null),
    load(id) {
      const asked = new RegExp(`^\0${PREFIX}(\\w+)-(first|rest)$`).exec(id);
      if (!asked) return null;
      first ??= broughtBy(firstEntries(src));
      return { code: textsModule(src, asked[1] as string, asked[2] as Part, first), map: null };
    },
    transformIndexHtml: {
      order: 'post',
      handler: (_html, { bundle }) =>
        bundle && [
          {
            tag: 'meta',
            attrs: { name: 'plimail-texts', content: JSON.stringify(textFiles(bundle)) },
            // Before the script that reads it.
            injectTo: 'head-prepend',
          },
        ],
    },
  };
}

/** `code` with each `import('./x')` that `waits` waiting for the texts too, or null when it has none. */
export function withTexts(code: string, program: Node, waits: (path: string) => boolean): string | null {
  const calls: Node[] = [];
  walk(program, (node) => {
    const path = node.type === 'ImportExpression' ? relative(node.source) : null;
    if (path && waits(path)) calls.push(node);
  });
  if (calls.length === 0) return null;
  let out = code;
  for (const { start, end } of calls.sort((a, b) => b.start - a.start))
    out = `${out.slice(0, start)}__withTexts(${out.slice(start, end)})${out.slice(end)}`;
  // At the end, so that every line keeps its number.
  return `${out}\nimport { withTexts as __withTexts } from '/src/i18n/core.ts';\n`;
}

/** What the first load imports later comes with the rest of the texts. A module fetched later finds them there. */
export function lateTexts(src: string): Plugin {
  const known = new Map<string, string[]>();
  let first = new Set<string>();
  const hasText = (file: string) => existsSync(file.replace(/\.ts$/, '.en.ts')) && file.endsWith('.ts');
  return {
    name: 'plimail-late-texts',
    enforce: 'pre',
    buildStart() {
      known.clear();
      first = broughtBy(firstEntries(src), known);
    },
    transform(code, id) {
      const file = id.replaceAll('\\', '/').split('?')[0] as string;
      if (!first.has(file) || file.startsWith(join(src, 'i18n/')) || !code.includes('import(')) return null;
      const program = this.parse(code, { lang: file.endsWith('x') ? 'tsx' : 'ts' });
      const waiting = withTexts(code, program as unknown as Node, (path) =>
        [...broughtBy([resolve(dirname(file), path)], known)].some((f) => hasText(f) && !first.has(f)),
      );
      return waiting === null ? null : { code: waiting, map: null };
    },
  };
}
