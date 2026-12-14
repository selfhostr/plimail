// Renders a `apps/web/e2e/mockups/*.dc.html` mockup to plain HTML, standing in for the design tool's `support.js`:
// runs the mockup's component (`renderVals()` with its default state and props) and expands its
// `<sc-for>`, `<sc-if>` and `{{…}}` templates. Enough for the four retained mockups; not a general engine.
import vm from 'node:vm';

type Scope = Record<string, unknown>;

function lookup(scope: Scope, expr: string): unknown {
  const e = expr.trim();
  if (e === 'true') return true;
  if (e === 'false') return false;
  let value: unknown = scope;
  for (const part of e.split('.')) value = (value as Scope | undefined)?.[part];
  return value;
}

function interpolate(text: string, scope: Scope): string {
  return text.replace(/\{\{([^}]+)\}\}/g, (_, expr: string) => {
    const v = lookup(scope, expr);
    return v === undefined || v === null || typeof v === 'function' ? '' : String(v);
  });
}

/** Index just after the tag that closes the `<name …>` opened at `start`, counting nested ones. */
function closingEnd(html: string, name: string, from: number): { innerEnd: number; end: number } {
  const re = new RegExp(`<${name}[\\s>]|</${name}>`, 'g');
  re.lastIndex = from;
  let depth = 1;
  for (let m = re.exec(html); m; m = re.exec(html)) {
    depth += m[0].startsWith('</') ? -1 : 1;
    if (depth === 0) return { innerEnd: m.index, end: m.index + m[0].length };
  }
  throw new Error(`unclosed <${name}>`);
}

function expand(html: string, scope: Scope): string {
  let out = '';
  let i = 0;
  const open = /<sc-(for|if)\b([^>]*)>/g;
  for (let m = open.exec(html); m; m = open.exec(html)) {
    const name = `sc-${m[1]}`;
    const { innerEnd, end } = closingEnd(html, name, m.index + m[0].length);
    const inner = html.slice(m.index + m[0].length, innerEnd);
    const attr = (a: string) => new RegExp(`${a}="\\{\\{([^}]+)\\}\\}"`).exec(m?.[2] ?? '')?.[1];
    out += interpolate(html.slice(i, m.index), scope);
    if (m[1] === 'for') {
      const list = lookup(scope, attr('list') ?? '') as unknown[] | undefined;
      const as = /as="([^"]+)"/.exec(m[2] ?? '')?.[1] ?? 'item';
      for (const item of list ?? []) out += expand(inner, { ...scope, [as]: item });
    } else if (lookup(scope, attr('value') ?? '')) {
      out += expand(inner, scope);
    }
    i = end;
    open.lastIndex = end;
  }
  return out + interpolate(html.slice(i), scope);
}

export function renderMockup(source: string): string {
  const script = /<script type="text\/x-dc"[^>]*data-props='([^']*)'[^>]*>([\s\S]*?)<\/script>/.exec(source);
  if (!script) throw new Error('no x-dc script');
  const propsSpec = JSON.parse(script[1] ?? '{}') as Record<string, { default?: unknown }>;
  const props = Object.fromEntries(Object.entries(propsSpec).map(([k, v]) => [k, v?.default]));
  const context = vm.createContext({});
  const vals = vm.runInContext(
    `class DCLogic { constructor(){ this.state = {}; this.props = ${JSON.stringify(props)}; } setState(){} }
     ${script[2]}
     new Component().renderVals();`,
    context,
  ) as Scope;
  const body = /<x-dc>([\s\S]*)<\/x-dc>/.exec(source)?.[1];
  if (!body) throw new Error('no <x-dc> body');
  const head = /<helmet>([\s\S]*?)<\/helmet>/.exec(body)?.[1] ?? '';
  const content = body.replace(/<helmet>[\s\S]*?<\/helmet>/, '');
  return `<!doctype html><html lang="fr"><head><meta charset="utf-8">${head}</head><body>${expand(content, vals)}</body></html>`;
}
