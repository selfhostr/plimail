// The rules the existing Settings > Server filters screen edits: one "contains" condition and one
// action each. They are stored as `SieveRule`s; `toFilterRules` gives them back to that screen as
// long as every rule still has that shape.

import { SieveScriptError } from './generate.ts';
import { type Checked, EMAIL_RE, isOneOf, oneLine, type SieveRule } from './model.ts';

export const FILTER_FIELDS = ['from', 'subject', 'recipient'] as const;
export const FILTER_ACTIONS = ['move', 'markRead', 'delete', 'redirect'] as const;

export type FilterRule = {
  field: (typeof FILTER_FIELDS)[number];
  contains: string;
  action: (typeof FILTER_ACTIONS)[number];
  /** For `move`: the mailbox path. */
  folder?: string;
  /** For `redirect`: the address. */
  address?: string;
};

const MAX_FILTER_RULES = 100;
const MAX_TEXT = 200;

/** Rules from that screen, in canonical form. */
export function validateFilterRules(input: unknown): Checked<FilterRule[]> {
  if (!Array.isArray(input)) return { ok: false, error: 'Rules must be a list' };
  if (input.length > MAX_FILTER_RULES) return { ok: false, error: `At most ${MAX_FILTER_RULES} rules` };
  const rules: FilterRule[] = [];
  for (const [index, raw] of input.entries()) {
    const r = raw as Record<string, unknown> | null;
    if (!r || typeof r !== 'object') return { ok: false, error: 'Invalid rule', index };
    if (!isOneOf(FILTER_FIELDS, r.field)) return { ok: false, error: 'Unknown field', index };
    if (!isOneOf(FILTER_ACTIONS, r.action)) return { ok: false, error: 'Unknown action', index };
    const contains = oneLine(r.contains, MAX_TEXT);
    if (!contains) return { ok: false, error: 'Each rule needs the text to look for', index };
    const rule: FilterRule = { field: r.field, contains, action: r.action };
    if (r.action === 'move') {
      const folder = oneLine(r.folder, MAX_TEXT);
      if (!folder) return { ok: false, error: 'Choose a folder', index };
      rule.folder = folder;
    } else if (r.action === 'redirect') {
      const address = oneLine(r.address, MAX_TEXT);
      if (!address || !EMAIL_RE.test(address))
        return { ok: false, error: 'Enter a valid address to redirect to', index };
      rule.address = address;
    }
    rules.push(rule);
  }
  return { ok: true, value: rules };
}

/**
 * As `SieveRule`s. `delete` files into `trashFolder` rather than discarding: a rule that matches
 * more than meant must not destroy unseen mail. Throws `no_trash` when one needs it and it is null.
 */
export function fromFilterRules(
  rules: readonly FilterRule[],
  opts: { trashFolder: string | null },
): SieveRule[] {
  return rules.map((r) => {
    const conditions = [{ field: r.field, operator: 'contains' as const, value: r.contains }];
    const base = { name: '', logic: 'all' as const, conditions };
    switch (r.action) {
      case 'move':
        return { ...base, actions: [{ type: 'fileinto', folder: r.folder ?? '' }], stop: true };
      case 'markRead':
        return { ...base, actions: [{ type: 'addflag', flag: '\\Seen' }], stop: false };
      case 'delete':
        if (!opts.trashFolder) throw new SieveScriptError('no_trash', 'No Trash folder to delete into');
        return { ...base, actions: [{ type: 'fileinto', folder: opts.trashFolder }], stop: true };
      default:
        return {
          ...base,
          actions: [{ type: 'redirect', address: r.address ?? '', copy: false }],
          stop: true,
        };
    }
  });
}

/** The same rules in that screen's form, or null when one of them does not fit it. */
export function toFilterRules(
  rules: readonly SieveRule[],
  opts: { trashFolder: string | null },
): FilterRule[] | null {
  const out: FilterRule[] = [];
  for (const r of rules) {
    const [c, more] = r.conditions;
    const [a, extra] = r.actions;
    if (
      more ||
      extra ||
      !c ||
      !a ||
      r.name !== '' ||
      r.logic !== 'all' ||
      r.enabled === false ||
      c.operator !== 'contains'
    )
      return null;
    if (c.field !== 'from' && c.field !== 'subject' && c.field !== 'recipient') return null;
    const base = { field: c.field, contains: c.value };
    if (a.type === 'addflag' && a.flag === '\\Seen' && !r.stop) out.push({ ...base, action: 'markRead' });
    else if (a.type === 'fileinto' && r.stop && a.folder === opts.trashFolder)
      out.push({ ...base, action: 'delete' });
    else if (a.type === 'fileinto' && r.stop) out.push({ ...base, action: 'move', folder: a.folder });
    else if (a.type === 'redirect' && !a.copy && r.stop)
      out.push({ ...base, action: 'redirect', address: a.address });
    else return null;
  }
  return out;
}
