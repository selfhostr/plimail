import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { collectRoutes, domainOf, fillPath, pathParams } from './routes.ts';

const route = (id: string, path = '/api/x') =>
  ({ id, method: 'GET', path, auth: 'session', responses: { 200: z.object({}) }, spec: 's' }) as const;

describe('collectRoutes', () => {
  it('finds every *Routes array, sorted, and names its domain', () => {
    const found = collectRoutes({
      mailReadRoutes: [route('mail.list')],
      authRoutes: [route('auth.me')],
      ErrorBody: z.object({}),
      notRoutes: 'x',
    });
    expect(found.map((d) => [d.exportName, d.domain])).toEqual([
      ['authRoutes', 'auth'],
      ['mailReadRoutes', 'mail-read'],
    ]);
  });

  it('refuses a route id defined twice', () => {
    expect(() => collectRoutes({ aRoutes: [route('x.y')], bRoutes: [route('x.y')] })).toThrow(/twice/);
  });
});

describe('domainOf', () => {
  it('turns the export name into the file name', () => {
    expect(domainOf('mailActionsRoutes')).toBe('mail-actions');
    expect(domainOf('v11EmptyRoutes')).toBe('v11-empty');
  });
});

describe('paths', () => {
  it('lists and fills Express params', () => {
    expect(pathParams('/api/a/:id/b/:part(*)')).toEqual(['id', 'part']);
    expect(fillPath('/api/a/:id/att/:part', { id: 'x y', part: 2 })).toBe('/api/a/x%20y/att/2');
    expect(fillPath('/api/thread/:id?')).toBe('/api/thread/');
    expect(() => fillPath('/api/a/:id')).toThrow(/:id/);
  });
});
