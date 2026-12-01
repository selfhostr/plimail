import type { RouteContract } from '@plimail/contract';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { mergeFixtures, plan, unknownFixtureIds } from './plan.ts';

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

  it('refuses the same route in two fixture files', () => {
    expect(() => mergeFixtures([{ 'a.b': {} }, { 'a.b': {} }])).toThrow(/twice/);
  });
});
