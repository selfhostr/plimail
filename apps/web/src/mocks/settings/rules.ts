import { route } from '@plimail/client';
import { HttpResponse, type RequestHandler } from 'msw';
import type { SieveFilterT } from '../../settings/rules/serverFilterModel.ts';
import type { SieveRuleT, SieveVacationT } from '../../settings/rules/sieveApi.tsx';
import * as fx from '../fixtures.ts';
import { body, fail, mockRoute } from './route.ts';

const T = '2026-11-01T09:00:00.000Z';
const PERSO = fx.accounts[0]?.id ?? '';

type Rule = {
  id: string;
  user_id: string;
  account_id: string | null;
  name: string;
  enabled: boolean;
  stop_processing: boolean;
  priority: number;
  condition_logic: string;
  conditions: unknown[];
  actions: unknown[];
  created_at: string;
  updated_at: string;
};

function initialRules(): Rule[] {
  const base = {
    user_id: fx.id(1),
    created_at: T,
    updated_at: T,
    condition_logic: 'AND',
    stop_processing: false,
  };
  return [
    {
      ...base,
      id: fx.id(8001),
      account_id: null,
      name: 'Newsletters',
      enabled: true,
      priority: 0,
      conditions: [{ field: 'from', operator: 'contains', value: 'newsletter' }],
      actions: [{ type: 'set_category', value: 'newsletter' }, { type: 'mark_read' }],
    },
    {
      ...base,
      id: fx.id(8002),
      account_id: PERSO,
      name: 'Factures',
      enabled: true,
      priority: 1,
      stop_processing: true,
      conditions: [{ field: 'subject', operator: 'contains', value: 'facture' }],
      actions: [{ type: 'move', value: 'Archive' }],
    },
    {
      ...base,
      id: fx.id(8003),
      account_id: null,
      name: 'Alertes',
      enabled: false,
      priority: 2,
      condition_logic: 'OR',
      conditions: [{ field: 'has_attachment' }, { field: 'read_status', value: 'unread' }],
      actions: [{ type: 'star' }],
    },
  ];
}

type Blocked = { id: string; user_id: string; email_address: string; created_at: string };
const initialBlocked = (): Blocked[] => [
  { id: fx.id(8101), user_id: fx.id(1), email_address: 'spam@pub.example', created_at: T },
];

type SieveAccount =
  | { kind: 'unsupported'; reason: string }
  | {
      kind: 'ok';
      rules: SieveRuleT[];
      /** The full filters; null for a script edited by hand. */
      filters: SieveFilterT[] | null;
      revision: number;
      writable: boolean;
      scripts?: { name: string; active: boolean }[];
      vacation: SieveVacationT | null;
      exists: boolean;
      managed: boolean;
      content: string | null;
      otherActive: string | null;
      canInclude: boolean;
      active: string | null;
      placement: 'active' | 'included' | 'inactive';
      extensions: string[];
    };

const EXT = ['fileinto', 'imap4flags', 'vacation', 'date', 'relational', 'include'];

function initialSieve(): Record<string, SieveAccount> {
  const ok = (over: Partial<Extract<SieveAccount, { kind: 'ok' }>> = {}): SieveAccount => ({
    kind: 'ok',
    rules: [],
    filters: [],
    revision: 1,
    writable: true,
    vacation: null,
    exists: true,
    managed: true,
    content: '# plimail\n',
    otherActive: null,
    canInclude: true,
    active: 'plimail',
    placement: 'active',
    extensions: EXT,
    ...over,
  });
  return {
    // Managed: one filter, a reply that is off.
    [fx.id(101)]: ok({
      rules: [{ field: 'from', contains: 'promo', action: 'move', folder: 'Archive' }],
      filters: [
        {
          name: 'Promos',
          logic: 'all',
          conditions: [{ field: 'from', operator: 'contains', value: 'promo' }],
          actions: [{ type: 'fileinto', folder: 'Archive' }],
          stop: true,
        },
        {
          name: 'Gros fichiers',
          logic: 'any',
          conditions: [{ field: 'size', operator: 'over', value: '10M' }],
          actions: [{ type: 'addflag', flag: '\\Flagged' }],
          stop: false,
          enabled: false,
        },
      ],
      vacation: {
        enabled: false,
        subject: 'Absent',
        body: 'Je reviens vite.',
        start: null,
        end: null,
        days: 7,
        addresses: [],
      },
    }),
    [fx.id(102)]: { kind: 'unsupported', reason: 'no_starttls' },
    // The user's own script is active and the server can include Plimail's.
    [fx.id(103)]: ok({
      exists: false,
      content: null,
      active: 'mon-script',
      otherActive: 'mon-script',
      placement: 'inactive',
    }),
    // The user's own script is active and the server cannot include.
    [fx.id(104)]: ok({
      exists: false,
      content: null,
      active: 'mon-script',
      otherActive: 'mon-script',
      canInclude: false,
      placement: 'inactive',
    }),
    // A script nobody at Plimail wrote.
    [fx.id(105)]: ok({
      managed: false,
      filters: null,
      content: 'require "fileinto";\nif header :contains "subject" "x" { fileinto "X"; }\n',
    }),
    [fx.id(106)]: ok({ extensions: ['fileinto'], writable: false }),
  };
}

let rules = initialRules();
let blocked = initialBlocked();
let sieve = initialSieve();
let nextId = 8500;
/** The bodies of the sieve save requests, oldest first. */
export const sieveSaves: { route: string; accountId: string; body: Record<string, unknown> }[] = [];

export function rulesState() {
  return rules;
}
export function blockedState() {
  return blocked;
}
export function sieveState() {
  return sieve;
}

function sieveOf(id: string | readonly string[] | undefined): SieveAccount | undefined {
  return sieve[String(id)];
}

const json = (value: unknown, status: number) => HttpResponse.json(value as never, { status });

function applyRule(r: Rule, b: Record<string, unknown>) {
  r.name = typeof b.name === 'string' ? b.name : '';
  r.account_id = typeof b.accountId === 'string' && b.accountId ? b.accountId : null;
  r.condition_logic = b.conditionLogic === 'OR' ? 'OR' : 'AND';
  r.conditions = (b.conditions as unknown[]) ?? [];
  r.actions = (b.actions as unknown[]) ?? [];
  r.enabled = b.enabled !== false;
  r.stop_processing = b.stopProcessing === true;
  r.updated_at = T;
}

/** The account password of the mock user: a new forward target needs it (403 reauth_required otherwise). */
export const MOCK_PASSWORD = 'mot de passe';

/** The answer to a save that adds a new forward target without the right password, or null. */
function reauthProblem(known: string[], targets: string[], given: unknown) {
  const key = (a: string) =>
    a
      .trim()
      .toLowerCase()
      .replace(/\+[^@]*@/, '@');
  const fresh = targets.filter((t) => !known.map(key).includes(key(t)));
  if (fresh.length === 0 || given === MOCK_PASSWORD) return null;
  return given
    ? fail(403, 'The current password is wrong', { code: 'wrong_password' })
    : fail(403, 'Enter your current password to forward mail to a new address.', { code: 'reauth_required' });
}

const ruleForwards = (actions: unknown[]) =>
  (actions as { type?: string; value?: string }[]).flatMap((a) =>
    a?.type === 'forward' && a.value ? [a.value] : [],
  );

function ruleProblem(b: Record<string, unknown>): string | null {
  for (const a of (b.actions as { type?: string; value?: string }[]) ?? []) {
    if (a.type === 'forward' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(a.value ?? '')) {
      return 'Forward action requires one valid email address';
    }
  }
  return null;
}

/** The mock server of Réglages > Règles et filtres. */
export const rulesHandlers: RequestHandler[] = [
  mockRoute(route('rules.list'), () => [...rules].sort((a, b) => a.priority - b.priority)),
  mockRoute(route('rules.create'), async ({ request }) => {
    const b = await body(request);
    const bad = ruleProblem(b);
    if (bad) return fail(400, bad);
    const known = rules.flatMap((x) => ruleForwards(x.actions));
    const refused = reauthProblem(known, ruleForwards((b.actions as unknown[]) ?? []), b.currentPassword);
    if (refused) return refused;
    const r: Rule = {
      id: fx.id(++nextId),
      user_id: fx.id(1),
      priority: rules.length,
      created_at: T,
      updated_at: T,
      account_id: null,
      name: '',
      enabled: true,
      stop_processing: false,
      condition_logic: 'AND',
      conditions: [],
      actions: [],
    };
    applyRule(r, b);
    rules.push(r);
    return json(r, 201);
  }),
  // Declared before `/api/rules/:id` so `reorder` and `run` are not read as ids.
  mockRoute(route('rules.reorder'), async ({ request }) => {
    const { ids } = await body<{ ids: string[] }>(request);
    if (ids.some((id) => !rules.some((r) => r.id === id))) return fail(403, 'One or more rules not found');
    ids.forEach((id, i) => {
      const r = rules.find((x) => x.id === id);
      if (r) r.priority = i;
    });
    return { ok: true };
  }),
  mockRoute(route('rules.run'), () => json({ ok: true, started: true }, 202)),
  mockRoute(route('rules.update'), async ({ params, request }) => {
    const r = rules.find((x) => x.id === params.id);
    if (!r) return fail(404, 'Rule not found');
    const b = await body(request);
    const bad = ruleProblem(b);
    if (bad) return fail(400, bad);
    const known = rules.flatMap((x) => ruleForwards(x.actions));
    const refused = reauthProblem(known, ruleForwards((b.actions as unknown[]) ?? []), b.currentPassword);
    if (refused) return refused;
    applyRule(r, b);
    return r;
  }),
  mockRoute(route('rules.delete'), ({ params }) => {
    if (!rules.some((x) => x.id === params.id)) return fail(404, 'Rule not found');
    rules = rules.filter((x) => x.id !== params.id);
    return { ok: true };
  }),
  mockRoute(route('blockList.list'), () => blocked),
  mockRoute(route('blockList.add'), async ({ request }) => {
    const { emailAddress } = await body<{ emailAddress: string }>(request);
    const email = String(emailAddress).trim().toLowerCase();
    const found = blocked.find((x) => x.email_address === email);
    if (found) return json(found, 201);
    const entry = { id: fx.id(++nextId), user_id: fx.id(1), email_address: email, created_at: T };
    blocked.unshift(entry);
    return json(entry, 201);
  }),
  mockRoute(route('blockList.remove'), ({ params }) => {
    if (!blocked.some((x) => x.id === params.id)) return fail(404, 'Entry not found');
    blocked = blocked.filter((x) => x.id !== params.id);
    return { ok: true };
  }),

  mockRoute(route('sieve.status'), ({ params }) => {
    const a = sieveOf(params.accountId);
    if (!a) return fail(404, 'Not found');
    if (a.kind === 'unsupported') return { supported: false, reason: a.reason };
    return {
      supported: true,
      implementation: 'Dovecot',
      extensions: a.extensions,
      scripts: a.scripts ?? [{ name: a.active ?? 'plimail', active: true }],
      active: a.active,
      otherActive: a.otherActive,
      placement: a.placement,
      canInclude: a.canInclude,
      writable: a.writable,
      plimail: {
        exists: a.exists,
        managed: a.managed,
        rules: a.managed ? a.rules : [],
        vacation: a.vacation,
        content: a.content,
        filters: a.filters,
        ...(a.filters ? { revision: `r${a.revision}` } : {}),
      },
    };
  }),
  mockRoute(route('sieve.check'), async ({ request }) => {
    const { content } = await body<{ content: string }>(request);
    if (content.includes('erreur'))
      return fail(422, 'line 1: syntax error', { code: 'sieve_rejected', serverCode: null });
    return { warnings: null };
  }),
  mockRoute(route('sieve.saveRules'), async ({ params, request }) => {
    const b = await body<{ rules: SieveRuleT[]; replaceActive?: boolean; activate?: boolean }>(request);
    sieveSaves.push({ route: 'saveRules', accountId: String(params.accountId), body: b });
    return saveInto(params.accountId, b, (a) => {
      a.rules = b.rules;
    });
  }),
  mockRoute(route('sieve.saveFilters'), async ({ params, request }) => {
    const b = await body<{
      filters: SieveFilterT[];
      revision?: string;
      replaceActive?: boolean;
      activate?: boolean;
      currentPassword?: string;
    }>(request);
    sieveSaves.push({ route: 'saveFilters', accountId: String(params.accountId), body: b });
    const a = sieveOf(params.accountId);
    const redirects = (list: SieveFilterT[] | null) =>
      (list ?? []).flatMap((f) => f.actions.flatMap((x) => (x.type === 'redirect' ? [x.address] : [])));
    const refused = reauthProblem(
      a?.kind === 'ok' ? redirects(a.filters) : [],
      redirects(b.filters),
      b.currentPassword,
    );
    if (refused) return refused;
    if (a?.kind === 'ok' && a.filters === null) {
      return fail(409, 'edited', { code: 'plimail_edited' });
    }
    if (a?.kind === 'ok' && b.revision !== undefined && b.revision !== `r${a.revision}`) {
      return fail(409, 'changed', { code: 'stale' });
    }
    return saveInto(params.accountId, b, (x) => {
      x.filters = b.filters;
      x.revision++;
    });
  }),
  mockRoute(route('sieve.saveVacation'), async ({ params, request }) => {
    const b = await body<{ vacation: SieveVacationT; replaceActive?: boolean; activate?: boolean }>(request);
    sieveSaves.push({ route: 'saveVacation', accountId: String(params.accountId), body: b });
    return saveInto(params.accountId, b, (a) => {
      a.vacation = b.vacation;
    });
  }),
  mockRoute(route('sieve.saveScript'), async ({ params, request }) => {
    const b = await body<{ content: string; replaceActive?: boolean; activate?: boolean }>(request);
    sieveSaves.push({ route: 'saveScript', accountId: String(params.accountId), body: b });
    if (b.content.includes('erreur'))
      return fail(422, 'line 1: syntax error', { code: 'sieve_rejected', serverCode: null });
    return saveInto(params.accountId, b, (a) => {
      a.content = b.content;
    });
  }),
];

function saveInto(
  accountId: string | readonly string[] | undefined,
  b: { replaceActive?: boolean; activate?: boolean },
  write: (a: Extract<SieveAccount, { kind: 'ok' }>) => void,
) {
  const a = sieveOf(accountId);
  if (!a) return fail(404, 'Not found');
  if (a.kind !== 'ok') return fail(400, 'oauth', { code: 'sieve_oauth_unsupported' });
  if (a.otherActive && !a.canInclude && !b.replaceActive && b.activate !== false) {
    return fail(409, 'Another script is active', { code: 'other_active', active: a.otherActive });
  }
  write(a);
  a.exists = true;
  if (b.activate !== false) {
    if (a.otherActive && b.replaceActive) {
      a.active = 'plimail';
      a.placement = 'active';
    } else if (a.otherActive) {
      a.placement = 'included';
    }
    a.otherActive = null;
  }
  return {
    ok: true,
    warnings: null,
    active: a.active,
    ...(b.activate === false ? {} : { placement: a.placement === 'inactive' ? 'active' : a.placement }),
  };
}

/** Puts the mock state back as it was (between tests). */
export function resetRulesMocks() {
  rules = initialRules();
  blocked = initialBlocked();
  sieve = initialSieve();
  nextId = 8500;
  sieveSaves.length = 0;
}
