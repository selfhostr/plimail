// The server filters (Sieve) as the form edits them, and back. The API takes the rule model of @plimail/sieve
// (`sieve.saveFilters`); the form shows its actions the way people think of them: mark read and flag are two
// `addflag`, forward and redirect are one `redirect` with or without a copy kept here.
import type { SieveFilter } from '@plimail/contract';
import type { z } from 'zod';
import { rt } from './strings.ts';

export type SieveFilterT = z.infer<typeof SieveFilter>;
export type FilterCondition = SieveFilterT['conditions'][number];
export type FilterAction = SieveFilterT['actions'][number];

export const SF_FIELDS = ['from', 'to', 'recipient', 'subject', 'header', 'size'] as const;
export const SF_TEXT_OPS = ['contains', 'not_contains', 'equals', 'starts_with', 'ends_with'] as const;
export const SF_SIZE_OPS = ['over', 'under'] as const;
export const SF_UNITS = ['K', 'M'] as const;
/** The action kinds the form offers; `keyword` only shows for a filter that already has one. */
export const SF_ACTIONS = ['move', 'markRead', 'flag', 'forward', 'redirect', 'discard'] as const;
export type SfField = (typeof SF_FIELDS)[number];
export type SfAction = (typeof SF_ACTIONS)[number] | 'keyword';
export type SfUnit = (typeof SF_UNITS)[number] | '';

export type CondDraft = {
  field: SfField;
  operator: string;
  value: string;
  headerName: string;
  /** For `size`. */
  unit: SfUnit;
};
export type ActDraft = { kind: SfAction; value: string };
export type FilterDraft = {
  name: string;
  logic: 'all' | 'any';
  conditions: CondDraft[];
  actions: ActDraft[];
  stop: boolean;
  enabled: boolean;
};

export const MAX_CONDITIONS = 20;
export const MAX_ACTIONS = 10;
const EMAIL_RE = /^[^\s@<>",;:()[\]\\]+@[^\s@<>",;:()[\]\\]+\.[^\s@<>",;:()[\]\\]+$/;

export const emptyCondition = (): CondDraft => ({
  field: 'from',
  operator: 'contains',
  value: '',
  headerName: '',
  unit: 'K',
});

export const emptyFilter = (): FilterDraft => ({
  name: '',
  logic: 'all',
  conditions: [emptyCondition()],
  actions: [{ kind: 'move', value: '' }],
  stop: false,
  enabled: true,
});

function toCondDraft(c: FilterCondition): CondDraft {
  if (c.field === 'size') {
    const m = /^(\d+)([KMG]?)$/.exec(c.value);
    // gigabytes are shown in megabytes, the form has no G
    if (m?.[2] === 'G')
      return {
        ...emptyCondition(),
        field: 'size',
        operator: c.operator,
        value: `${Number(m[1]) * 1024}`,
        unit: 'M',
      };
    return {
      ...emptyCondition(),
      field: 'size',
      operator: c.operator,
      value: m?.[1] ?? c.value,
      unit: (m?.[2] ?? '') as SfUnit,
    };
  }
  return {
    ...emptyCondition(),
    field: c.field,
    operator: c.operator,
    value: c.value,
    headerName: c.headerName ?? '',
  };
}

function toActDraft(a: FilterAction): ActDraft {
  switch (a.type) {
    case 'fileinto':
      return { kind: 'move', value: a.folder };
    case 'addflag':
      if (a.flag === '\\Seen') return { kind: 'markRead', value: '' };
      if (a.flag === '\\Flagged') return { kind: 'flag', value: '' };
      return { kind: 'keyword', value: a.flag };
    case 'discard':
      return { kind: 'discard', value: '' };
    case 'redirect':
      return { kind: a.copy ? 'forward' : 'redirect', value: a.address };
  }
}

export function toDraft(f: SieveFilterT): FilterDraft {
  return {
    name: f.name,
    logic: f.logic,
    conditions: f.conditions.map(toCondDraft),
    actions: f.actions.map(toActDraft),
    stop: f.stop,
    enabled: f.enabled !== false,
  };
}

function fromCond(c: CondDraft): FilterCondition {
  if (c.field === 'size') {
    return {
      field: 'size',
      operator: c.operator as FilterCondition['operator'],
      value: `${c.value.trim()}${c.unit}`,
    };
  }
  return {
    field: c.field,
    operator: c.operator as FilterCondition['operator'],
    value: c.value.trim(),
    ...(c.field === 'header' ? { headerName: c.headerName.trim().toLowerCase() } : {}),
  };
}

function fromAct(a: ActDraft): FilterAction {
  switch (a.kind) {
    case 'move':
      return { type: 'fileinto', folder: a.value };
    case 'markRead':
      return { type: 'addflag', flag: '\\Seen' };
    case 'flag':
      return { type: 'addflag', flag: '\\Flagged' };
    case 'keyword':
      return { type: 'addflag', flag: a.value };
    case 'discard':
      return { type: 'discard' };
    case 'forward':
      return { type: 'redirect', address: a.value.trim(), copy: true };
    case 'redirect':
      return { type: 'redirect', address: a.value.trim(), copy: false };
  }
}

export function fromDraft(d: FilterDraft): SieveFilterT {
  return {
    name: d.name.trim(),
    logic: d.logic,
    conditions: d.conditions.map(fromCond),
    actions: d.actions.map(fromAct),
    stop: d.stop,
    ...(d.enabled ? {} : { enabled: false as const }),
  };
}

/** What is wrong with the draft, in the words of the form; null when it can be saved. */
export function filterProblem(d: FilterDraft, ownAddresses: readonly string[]): string | null {
  if (d.conditions.length === 0) return rt.noConditions;
  if (d.actions.length === 0) return rt.noActions;
  for (const c of d.conditions) {
    if (c.field === 'size') {
      if (!/^[1-9]\d{0,8}$/.test(c.value.trim())) return rt.sf.badSize;
    } else if (!c.value.trim()) return rt.emptyValue;
    if (c.field === 'header' && !/^[!-9;-~]{1,100}$/.test(c.headerName.trim())) return rt.emptyHeader;
  }
  const own = new Set(ownAddresses.map((a) => a.trim().toLowerCase()));
  let redirects = 0;
  for (const a of d.actions) {
    if (a.kind === 'move' && !a.value) return rt.noFolder;
    if (a.kind === 'forward' || a.kind === 'redirect') {
      redirects++;
      if (!EMAIL_RE.test(a.value.trim())) return rt.badAddress;
      if (own.has(a.value.trim().toLowerCase())) return rt.sf.redirectLoop;
    }
  }
  if (redirects > 4) return rt.sf.tooManyRedirects;
  return null;
}

/** The action kinds row `index` may take: one of each, except moves and redirects (`-1`: a new row). */
export function actionKindsFor(actions: readonly ActDraft[], index: number): SfAction[] {
  const taken = new Set(actions.filter((_, i) => i !== index).map((a) => a.kind));
  const kinds: SfAction[] = SF_ACTIONS.filter(
    (k) => k === 'move' || k === 'forward' || k === 'redirect' || !taken.has(k),
  );
  if (actions[index]?.kind === 'keyword') kinds.push('keyword');
  return kinds;
}

function conditionText(c: FilterCondition): string {
  if (c.field === 'size') return rt.sf.sizeSummary(c.operator === 'under', c.value);
  const field = c.field === 'header' ? `${rt.fields.header} ${c.headerName ?? ''}` : rt.sf.fields[c.field];
  return `${field} ${rt.operators[c.operator as keyof typeof rt.operators] ?? c.operator} « ${c.value} »`;
}

function actionText(a: FilterAction): string {
  switch (a.type) {
    case 'fileinto':
      return `${rt.sf.short.move} : ${a.folder}`;
    case 'addflag':
      return a.flag === '\\Seen'
        ? rt.sf.short.markRead
        : a.flag === '\\Flagged'
          ? rt.sf.short.flag
          : `${rt.sf.short.keyword} ${a.flag}`;
    case 'discard':
      return rt.sf.short.discard;
    case 'redirect':
      return `${a.copy ? rt.sf.short.forward : rt.sf.short.redirect} : ${a.address}`;
  }
}

/** One line for the list: conditions, then what happens. */
export function filterSummary(f: SieveFilterT): string {
  const conds = f.conditions.map(conditionText).join(f.logic === 'any' ? rt.or : rt.and);
  const acts = f.actions.map(actionText).join(', ');
  return `${conds} → ${acts}${f.stop ? ` · ${rt.stops}` : ''}`;
}
