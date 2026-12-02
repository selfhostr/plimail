// A Plimail rule as the form edits it, and its conversion to and from the API row (specs/api/rules.md).
// A row the form cannot show without losing something (an unknown field, operator or action type) reads as
// `null`: the list shows it, with no « Modifier », and the toggle and the order still work on it.

import type { InboxRuleRow } from '@plimail/contract';
import type { z } from 'zod';
import { rt } from './strings.ts';

export type Row = z.infer<typeof InboxRuleRow>;

export const FIELDS = ['from', 'to', 'subject', 'body', 'header', 'has_attachment', 'read_status'] as const;
export const OPERATORS = ['contains', 'not_contains', 'equals', 'starts_with', 'ends_with', 'regex'] as const;
export const ACTION_TYPES = [
  'move',
  'archive',
  'delete',
  'forward',
  'mark_read',
  'star',
  'set_category',
  'notify',
] as const;
export const CATEGORIES = ['primary', 'newsletter', 'promotion', 'automated', 'social'] as const;
const DESTINATIONS = ['move', 'archive', 'delete'] as const;

export type Field = (typeof FIELDS)[number];
export type Operator = (typeof OPERATORS)[number];
export type ActionType = (typeof ACTION_TYPES)[number];

export type Cond = { field: Field; operator: Operator; value: string; headerName: string };
export type Act = { type: ActionType; value: string };
export type Draft = {
  name: string;
  /** Empty: every account. */
  accountId: string;
  logic: 'AND' | 'OR';
  conditions: Cond[];
  actions: Act[];
  stop: boolean;
  enabled: boolean;
};

const has = <T extends string>(list: readonly T[], v: unknown): v is T => list.includes(v as T);
const obj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

export const emptyDraft = (): Draft => ({
  name: '',
  accountId: '',
  logic: 'AND',
  conditions: [{ field: 'from', operator: 'contains', value: '', headerName: '' }],
  actions: [{ type: 'archive', value: '' }],
  stop: false,
  enabled: true,
});

export function parseRow(row: Row): Draft | null {
  const conditions: Cond[] = [];
  for (const c of row.conditions) {
    if (!obj(c) || !has(FIELDS, c.field)) return null;
    const operator = c.operator === undefined ? 'contains' : c.operator;
    if (!has(OPERATORS, operator)) return null;
    conditions.push({
      field: c.field,
      operator,
      value: typeof c.value === 'string' ? c.value : '',
      headerName: typeof c.headerName === 'string' ? c.headerName : '',
    });
  }
  const actions: Act[] = [];
  for (const a of row.actions) {
    if (!obj(a) || !has(ACTION_TYPES, a.type)) return null;
    actions.push({ type: a.type, value: typeof a.value === 'string' ? a.value : '' });
  }
  return {
    name: row.name,
    accountId: row.account_id ?? '',
    logic: row.condition_logic === 'OR' ? 'OR' : 'AND',
    conditions,
    actions,
    stop: row.stop_processing,
    enabled: row.enabled,
  };
}

/** The body of create and update. */
export function toBody(d: Draft) {
  return {
    name: d.name.trim(),
    accountId: d.accountId || null,
    conditionLogic: d.logic,
    conditions: d.conditions.map((c) => {
      if (c.field === 'has_attachment') return { field: c.field };
      if (c.field === 'read_status') return { field: c.field, value: c.value };
      const base = { field: c.field, operator: c.operator, value: c.value };
      return c.field === 'header' ? { ...base, headerName: c.headerName.trim() } : base;
    }),
    actions: d.actions.map((a) =>
      a.type === 'move' || a.type === 'forward' || a.type === 'set_category'
        ? { type: a.type, value: a.value.trim() }
        : { type: a.type },
    ),
    enabled: d.enabled,
    stopProcessing: d.stop,
  };
}

/** The body that sends an existing row back whole, with one thing changed (the enable switch). */
export function rowBody(row: Row, enabled: boolean) {
  return {
    name: row.name,
    accountId: row.account_id,
    conditionLogic: row.condition_logic,
    conditions: row.conditions,
    actions: row.actions,
    enabled,
    stopProcessing: row.stop_processing,
  };
}

const ADDRESS = /^[^\s<>(),;:@]+@[^\s<>(),;:@]+\.[^\s<>(),;:@]+$/;
export const isAddress = (v: string) => ADDRESS.test(v.trim());

/** The first thing wrong with a draft, as a text, or null. Mirrors the server's checks the form can see. */
export function problem(d: Draft): string | null {
  if (d.conditions.length === 0) return rt.noConditions;
  for (const c of d.conditions) {
    if (c.field === 'has_attachment') continue;
    if (c.field === 'read_status') continue;
    if (!c.value.trim()) return rt.emptyValue;
    if (c.field === 'header' && !c.headerName.trim()) return rt.emptyHeader;
    if (c.operator === 'regex' && c.value.length > 200) return rt.badRegex;
  }
  if (d.actions.length === 0) return rt.noActions;
  for (const a of d.actions) {
    if (a.type === 'move' && !a.value.trim()) return rt.noFolder;
    if (a.type === 'forward' && !isAddress(a.value)) return rt.badAddress;
  }
  return null;
}

/** The action types a row may still pick: each once, and one destination (move, archive, delete) at most. */
export function typesFor(actions: readonly Act[], index: number, allAccounts: boolean): ActionType[] {
  const others = actions.filter((_, i) => i !== index).map((a) => a.type);
  const hasDestination = others.some((t) => has(DESTINATIONS, t));
  return ACTION_TYPES.filter(
    (t) =>
      !others.includes(t) &&
      !(has(DESTINATIONS, t) && hasDestination) &&
      // A folder path only means something on one account.
      !(t === 'move' && allAccounts),
  );
}

export function conditionText(c: Cond): string {
  if (c.field === 'has_attachment') return rt.hasAttachment;
  if (c.field === 'read_status')
    return `${rt.fields.read_status} : ${rt.readStates[c.value === 'read' ? 'read' : 'unread']}`;
  const head = c.field === 'header' ? `${rt.fields.header} ${c.headerName}` : rt.fields[c.field];
  return `${head} ${rt.operators[c.operator]} « ${c.value} »`;
}

export function actionText(a: Act): string {
  if (a.type === 'move' || a.type === 'forward') return `${rt.actionShort[a.type]} ${a.value}`.trim();
  if (a.type === 'set_category') {
    return `${rt.actionShort.set_category} ${has(CATEGORIES, a.value) ? rt.categories[a.value] : a.value}`.trim();
  }
  return rt.actionShort[a.type];
}

export function summary(d: Draft): string {
  const join = d.logic === 'OR' ? rt.or : rt.and;
  return `${d.conditions.map(conditionText).join(join)} → ${d.actions.map(actionText).join(', ')}`;
}
