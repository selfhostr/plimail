import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as accounts from './api/accounts.ts';
import * as admin from './api/admin.ts';
import * as auth from './api/auth.ts';
import * as calendar from './api/calendar.ts';
import * as contactGroups from './api/contact-groups.ts';
import * as contacts from './api/contacts.ts';
import * as mailActions from './api/mail-actions.ts';
import * as mailRead from './api/mail-read.ts';
import * as mailSend from './api/mail-send.ts';
import * as signatures from './api/signatures.ts';
import * as system from './api/system.ts';
import * as v11Empty from './api/v1-1-empty.ts';
import type { RouteContract } from './route.ts';

/**
 * What the real frontend sends, as recorded in the legacy HAR, against the input schemas of the contract.
 * The frontend is the reference: a failure here means the contract refuses something the old backend accepted.
 */

type Entry = {
  method: string;
  url: string;
  status?: number;
  requestBody?: unknown;
};

const routes: RouteContract[] = [
  accounts,
  admin,
  auth,
  calendar,
  contactGroups,
  contacts,
  mailActions,
  mailRead,
  mailSend,
  signatures,
  system,
  v11Empty,
].flatMap((mod) =>
  Object.entries(mod)
    .filter(([name, list]) => name.endsWith('Routes') && Array.isArray(list))
    .flatMap(([, list]) => list as RouteContract[]),
);

const har = JSON.parse(
  readFileSync(new URL('../../../e2e/har/recordings/legacy.har.json', import.meta.url), 'utf8'),
) as { log: { entries: Entry[] } };
const entries = har.log.entries.filter((e) => e.url.startsWith('/api/'));

/** Placeholders of the normalizer back to values of the right shape. */
function denormalize(value: unknown): unknown {
  if (typeof value === 'string') {
    const uuid = /^<uuid:(\d+)>$/.exec(value);
    if (uuid) return `00000000-0000-4000-8000-${uuid[1]?.padStart(12, '0')}`;
    if (value === '<date>') return '2026-01-01T00:00:00.000Z';
    const id = /^<id:(\d+)>$/.exec(value);
    if (id) return Number(id[1]) + 1000;
    return value
      .replace(/<uuid:(\d+)>/g, (_, n: string) => `00000000-0000-4000-8000-${n.padStart(12, '0')}`)
      .replace(/<date>/g, '2026-01-01T00:00:00.000Z');
  }
  if (Array.isArray(value)) return value.map(denormalize);
  if (value && typeof value === 'object')
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, denormalize(v)]));
  return value;
}

function matchPath(template: string, path: string): Record<string, string> | null {
  const t = template.split('/');
  const p = path.split('/');
  if (t.length !== p.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < t.length; i++) {
    const seg = t[i] as string;
    const got = p[i] as string;
    if (seg.startsWith(':')) params[seg.slice(1)] = decodeURIComponent(got);
    else if (seg !== got) return null;
  }
  return params;
}

/** A static segment beats a parameter: `/messages/bulk-read` before `/messages/:id`. */
function find(method: string, path: string) {
  let best: { route: RouteContract; params: Record<string, string>; score: number } | undefined;
  for (const route of routes) {
    if (route.method !== method) continue;
    const params = matchPath(route.path, path);
    if (!params) continue;
    const score = route.path.split('/').filter((s) => !s.startsWith(':')).length;
    if (!best || score > best.score) best = { route, params, score };
  }
  return best;
}

/** Express-like query: repeated keys become arrays. */
function parseQuery(search: string): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  for (const [k, v] of new URLSearchParams(search)) {
    const prev = out[k];
    out[k] = prev === undefined ? v : Array.isArray(prev) ? [...prev, v] : [prev, v];
  }
  return out;
}

describe('requests recorded from the real frontend', () => {
  const matched = entries.map((e) => {
    const [rawPath = '', search = ''] = e.url.split('?');
    return { e, hit: find(e.method, rawPath), search };
  });

  it('pairs most of the V1 requests with a contract route', () => {
    expect(matched.filter((m) => m.hit).length).toBeGreaterThan(50);
  });

  for (const { e, hit, search } of matched) {
    if (!hit) continue;
    it(`${e.method} ${e.url.slice(0, 90)} -> ${hit.route.id}`, () => {
      const { route, params } = hit;
      const fail = (what: string, r: { success: boolean; error?: unknown }) =>
        expect(r.success, `${route.id} ${what}: ${JSON.stringify((r as { error?: unknown }).error)}`).toBe(
          true,
        );
      if (route.params) fail('params', route.params.safeParse(denormalize(params)));
      if (route.query) fail('query', route.query.safeParse(denormalize(parseQuery(search))));
      if (route.body && e.requestBody !== undefined)
        fail('body', route.body.safeParse(denormalize(e.requestBody)));
    });
  }
});
