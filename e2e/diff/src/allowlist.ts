import type { Difference, Kind, Source, Value } from './types.ts';

/** A value condition: the exact JSON value, `'(absent)'`, or a predicate. */
export type ValueMatch = Value | '(absent)' | ((v: Value) => boolean);

/**
 * One explained difference. Every field given must match; a rule with only `reason` explains
 * everything, so give at least `route`. Globs: in `route`, `*` is any text; in `path`, `*` is one
 * segment (no `.`) and `**` any number of them.
 */
export type Rule = {
  /** Matched against the route key (`GET /api/accounts`), the contract route id (`accounts.list`) or the case title. */
  route: string | readonly string[];
  source?: Source | readonly Source[];
  path?: string | readonly string[];
  kind?: Kind | readonly Kind[];
  legacy?: ValueMatch;
  new?: ValueMatch;
  /** A condition on both values at once, for a difference that is only fine in one relation (`new < old`). */
  pair?: (legacy: Value, next: Value) => boolean;
  /**
   * At most this many differences of a comparison are explained by the rule (a call known to come once
   * too often); the next ones stay unexplained.
   */
  times?: number;
  /** Why the difference is fine. Shown in the report. */
  reason: string;
};

const list = <T>(v: T | readonly T[] | undefined): readonly T[] | undefined =>
  v === undefined ? undefined : Array.isArray(v) ? (v as readonly T[]) : [v as T];

const esc = (s: string) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&');

export function routeGlob(glob: string): RegExp {
  return new RegExp(`^${glob.split('*').map(esc).join('.*')}$`);
}

export function pathGlob(glob: string): RegExp {
  // `a.**.b` also matches `a[].b` and `a.b`: the dot before `**` is part of the wildcard.
  const parts = glob.split('**');
  const source = parts
    .map((part, i) => (i < parts.length - 1 && part.endsWith('.') ? part.slice(0, -1) : part))
    .map((part) => part.split('*').map(esc).join('[^.]*'))
    .join('.*');
  return new RegExp(`^${source}$`);
}

function valueMatches(want: ValueMatch, got: Value): boolean {
  if (typeof want === 'function') return want(got);
  if (want === '(absent)') return got === undefined;
  return JSON.stringify(want) === JSON.stringify(got);
}

export function ruleMatches(rule: Rule, d: Difference): boolean {
  const routes = list(rule.route) ?? [];
  const names = [d.key, d.routeId, d.case].filter((x): x is string => !!x);
  if (!routes.some((g) => names.some((n) => routeGlob(g).test(n)))) return false;
  const sources = list(rule.source);
  if (sources && !sources.includes(d.source)) return false;
  const paths = list(rule.path);
  if (paths && !paths.some((g) => pathGlob(g).test(d.path))) return false;
  const kinds = list(rule.kind);
  if (kinds && !kinds.includes(d.kind)) return false;
  if ('legacy' in rule && !valueMatches(rule.legacy, d.legacy)) return false;
  if ('new' in rule && !valueMatches(rule.new, d.new)) return false;
  if (rule.pair && !rule.pair(d.legacy, d.new)) return false;
  return true;
}

export type Explained = { differences: Difference[]; unexplained: number; unusedRules: Rule[] };

/** Marks each difference with the reason of the first rule that matches it. */
export function explain(differences: readonly Difference[], rules: readonly Rule[]): Explained {
  const used = new Map<Rule, number>();
  let unexplained = 0;
  const out = differences.map((d) => {
    const rule = rules.find(
      (r) => (r.times === undefined || (used.get(r) ?? 0) < r.times) && ruleMatches(r, d),
    );
    if (!rule) {
      unexplained++;
      return d;
    }
    used.set(rule, (used.get(rule) ?? 0) + 1);
    return { ...d, explainedBy: rule.reason };
  });
  return { differences: out, unexplained, unusedRules: rules.filter((r) => !used.has(r)) };
}
