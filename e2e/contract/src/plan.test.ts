import type { RouteContract } from '@plimail/contract';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { mergeFixtures, plan, skippedRoutes, unknownFixtureIds } from './plan.ts';

const r = (id: string, method: RouteContract['method'], path: string): RouteContract => ({
  id,
  method,
  path,
  auth: 'session',
  responses: { 200: z.unknown() },
  spec: 's',
});

const domains = [
  {
    domain: 'mail',
    exportName: 'mailRoutes',
    routes: [
      r('mail.delete', 'DELETE', '/api/mail/messages/:id'),
      r('mail.list', 'GET', '/api/mail/messages'),
      r('mail.get', 'GET', '/api/mail/messages/:id'),
      r('mail.move', 'POST', '/api/mail/move'),
      { ...r('mail.search', 'GET', '/api/search'), query: z.object({ q: z.string() }) },
    ],
  },
  { domain: 'auth', exportName: 'authRoutes', routes: [r('auth.logout', 'POST', '/api/auth/logout')] },
];

describe('plan', () => {
  const fixtures = mergeFixtures([
    { 'mail.delete': { params: { id: '1' } }, 'auth.logout': { phase: 'last' } },
    { 'mail.get': [{ name: 'plain' }, { name: 'html' }] },
  ]);
  const cases = plan(domains, fixtures);

  it('runs reads, then writes, then deletes, then the last ones', () => {
    expect(cases.map((c) => [c.phase, c.title])).toEqual([
      ['read', 'mail.list [auto]'],
      ['read', 'mail.get [plain]'],
      ['read', 'mail.get [html]'],
      ['read', 'mail.search'],
      ['write', 'mail.move'],
      ['destroy', 'mail.delete'],
      ['last', 'auth.logout'],
    ]);
  });

  it('makes up a case only for a GET without params, and leaves the rest as todo', () => {
    expect(cases.find((c) => c.route.id === 'mail.list')?.auto).toBe(true);
    expect(cases.find((c) => c.route.id === 'mail.move')?.fixture).toBeNull();
    // a required query param needs a fixture too
    expect(cases.find((c) => c.route.id === 'mail.search')?.fixture).toBeNull();
  });

  it('reports fixtures that name no route', () => {
    expect(unknownFixtureIds(domains, mergeFixtures([{ 'mail.typo': {} }]))).toEqual(['mail.typo']);
  });

  it('skips legacySkip cases only against the old backend', () => {
    const own = mergeFixtures([{ 'mail.move': { legacySkip: 'V1.1-empty' } }]);
    expect(plan(domains, own, 'legacy').find((c) => c.route.id === 'mail.move')?.fixture?.skip).toBe(
      'V1.1-empty',
    );
    expect(plan(domains, own, 'new').find((c) => c.route.id === 'mail.move')?.fixture?.skip).toBeUndefined();
    expect([...skippedRoutes(own, 'legacy')]).toEqual(['mail.move']);
    expect([...skippedRoutes(own, 'new')]).toEqual([]);
  });

  it('skips newSkip cases only against the new backend', () => {
    const own = mergeFixtures([
      {
        'mail.move': [
          { name: 'v1', legacySkip: 'V1 answer' },
          { name: 'old', newSkip: 'old answer' },
        ],
      },
    ]);
    const run = (target: 'legacy' | 'new') =>
      plan(domains, own, target)
        .filter((c) => c.route.id === 'mail.move')
        .map((c) => [c.fixture?.name, c.fixture?.skip]);
    expect(run('legacy')).toEqual([
      ['v1', 'V1 answer'],
      ['old', undefined],
    ]);
    expect(run('new')).toEqual([
      ['v1', undefined],
      ['old', 'old answer'],
    ]);
    expect([...skippedRoutes(own, 'new')]).toEqual([]);
  });

  it('refuses the same route in two fixture files', () => {
    expect(() => mergeFixtures([{ 'a.b': {} }, { 'a.b': {} }])).toThrow(/twice/);
  });
});
