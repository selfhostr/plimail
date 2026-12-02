// Plimail's inbox rules (the `inbox_rules` rows that packages/imap runs on new mail, see
// specs/api/rules.md) as Sieve rules, so the mail server can apply them at delivery.
//
// What does not carry over, and why:
// - Conditions on the body, attachments, read status and regex patterns have no faithful Sieve
//   form here. A rule with one of them is left out whole: dropping only that condition would make
//   the rule match more mail than the user asked for.
// - set_category and notify are Plimail's own notions; they are dropped from the rule (listed in
//   `dropped`), and a rule left with no action is left out.
// - from/to equals, starts_with and ends_with compare the address only, not the display name.
// - Plimail keeps the first destination across rules; Sieve would file one copy per matching rule.
//   So a rule with a destination ends the list (`stop`), like stop_processing.
import type { SieveAction, SieveCondition, SieveRule } from './model.ts';
import { validateRule } from './model.ts';

/** The fields of an `inbox_rules` row this needs (names as packages/imap reads them). */
export type InboxRuleInput = {
  name?: string | null;
  enabled?: boolean;
  conditionLogic?: string | null;
  conditions: readonly unknown[];
  actions: readonly unknown[];
  stopProcessing?: boolean;
};

export type Converted =
  | { ok: true; rule: SieveRule; dropped: string[] }
  | {
      ok: false;
      reason: 'disabled' | 'no_condition' | 'unsupported_condition' | 'no_action' | 'invalid';
      detail: string;
    };

const FIELDS = new Set(['from', 'to', 'subject', 'header']);
const OPERATORS = new Set(['contains', 'not_contains', 'equals', 'starts_with', 'ends_with']);

export function fromInboxRule(
  input: InboxRuleInput,
  folders: { trash: string | null; archive: string | null },
): Converted {
  if (input.enabled === false) return { ok: false, reason: 'disabled', detail: 'The rule is off' };
  if (input.conditions.length === 0) return { ok: false, reason: 'no_condition', detail: 'No condition' };
  const conditions: SieveCondition[] = [];
  for (const raw of input.conditions) {
    const c = (raw ?? {}) as Record<string, unknown>;
    const field = String(c.field ?? '');
    const operator = String(c.operator ?? 'contains');
    if (!FIELDS.has(field) || !OPERATORS.has(operator)) {
      return { ok: false, reason: 'unsupported_condition', detail: `${field} ${operator}` };
    }
    conditions.push({
      field,
      operator,
      value: typeof c.value === 'string' ? c.value : '',
      ...(field === 'header' ? { headerName: String(c.headerName ?? '') } : {}),
    } as SieveCondition);
  }
  const flags: SieveAction[] = [];
  const forwards: SieveAction[] = [];
  let destination: SieveAction | null = null;
  const dropped: string[] = [];
  for (const raw of input.actions) {
    const a = (raw ?? {}) as Record<string, unknown>;
    const value = typeof a.value === 'string' ? a.value.trim() : '';
    switch (a.type) {
      case 'mark_read':
        flags.push({ type: 'addflag', flag: '\\Seen' });
        break;
      case 'star':
        flags.push({ type: 'addflag', flag: '\\Flagged' });
        break;
      case 'forward':
        // Plimail forwards and still delivers: :copy keeps the message
        if (forwards.length === 0) forwards.push({ type: 'redirect', address: value, copy: true });
        break;
      case 'move':
      case 'archive':
      case 'delete': {
        const folder = a.type === 'move' ? value : a.type === 'archive' ? folders.archive : folders.trash;
        if (destination) break;
        if (!folder) dropped.push(String(a.type));
        else destination = { type: 'fileinto', folder };
        break;
      }
      default:
        dropped.push(String(a.type));
    }
  }
  const actions = [...flags, ...forwards, ...(destination ? [destination] : [])];
  if (actions.length === 0) return { ok: false, reason: 'no_action', detail: dropped.join(', ') };
  const checked = validateRule({
    name: input.name ?? '',
    logic: input.conditionLogic === 'OR' ? 'any' : 'all',
    conditions,
    actions,
    stop: input.stopProcessing === true || destination !== null,
  });
  if (!checked.ok) return { ok: false, reason: 'invalid', detail: checked.error };
  return { ok: true, rule: checked.value, dropped };
}
