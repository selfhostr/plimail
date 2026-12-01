import * as contract from '@plimail/contract';
import { describe, expect, it } from 'vitest';
import { DiffRecorder, LEGACY_OUTBOUND, toEntry, toFrames } from './differential.ts';
import { collectRoutes } from './routes.ts';

const response = (status: number, body: unknown) => ({
  status,
  headers: new Headers(),
  body,
  contentType: body === undefined ? '' : 'application/json',
});

describe('contract differential', () => {
  it('turns a call into a normalized entry: origin, ids, secrets and dates go', () => {
    const entry = toEntry(
      'http://localhost:13000',
      'POST',
      {
        request: { path: '/api/auth/login', body: { username: 'a', password: 'pw-123' } },
        response: response(200, {
          user: { id: '3f2b1c4e-1111-4222-8333-444455556666', created_at: '2026-12-01T10:00:00Z' },
          url: 'http://localhost:13000/x',
        }),
      },
      ['pw-123'],
    );
    expect(entry).toMatchObject({
      method: 'POST',
      url: '/api/auth/login',
      status: 200,
      responseBody: { user: { id: '<uuid:1>', created_at: '<date>' }, url: '{BASE}/x' },
    });
    expect(JSON.stringify(entry)).not.toContain('pw-123');
    expect(toEntry('http://x', 'GET', { error: 'boom' }, []).status).toBe(0);
  });

  it('compares the two answers of a case with the allowlist, run ids aliased', () => {
    const recorder = new DiffRecorder(
      [{ route: 'auth.me', path: 'response.extra', reason: 'known' }],
      { aliases: [['run1', '<run>']] },
      { aliases: [['run2', '<run>']] },
    );
    const a = toEntry(
      'http://a',
      'GET',
      { request: { path: '/api/auth/me' }, response: response(200, { s: 'Contract run1' }) },
      [],
    );
    const b = toEntry(
      'http://b',
      'GET',
      { request: { path: '/api/auth/me' }, response: response(200, { s: 'Contract run2', extra: 1 }) },
      [],
    );
    expect(
      recorder.add({
        domain: 'auth',
        routeId: 'auth.me',
        title: 'auth.me',
        key: 'GET /api/auth/me',
        legacy: a,
        new: b,
      }),
    ).toEqual([]);
    const c = toEntry(
      'http://b',
      'GET',
      { request: { path: '/api/auth/me' }, response: response(500, {}) },
      [],
    );
    expect(
      recorder.add({
        domain: 'auth',
        routeId: 'auth.me',
        title: 'auth.me [2]',
        key: 'GET /api/auth/me',
        legacy: a,
        new: c,
      }),
    ).toHaveLength(1);
    recorder.add({
      domain: 'auth',
      routeId: 'auth.me',
      title: 'auth.me [3]',
      key: 'GET /api/auth/me',
      new: c,
      note: 'why',
    });
    const frames = toFrames([{ at: 0, raw: '{"type":"connected"}' }], 'http://a', []);
    expect(frames).toEqual([{ dir: 'receive', data: { type: 'connected' } }]);
    expect(recorder.frames(frames, [])).toHaveLength(1);
    const { markdown, unexplained } = recorder.report({ legacy: 'http://a', new: 'http://b' });
    expect(unexplained).toBe(2);
    expect(markdown).toContain('| cases compared | 2 |');
    expect(markdown).toContain('- auth.me [3]: why');
    expect(markdown).toContain('**known** (1)');
  });

  it('every route kept away from the old backend exists in the contract', () => {
    const ids = new Set(
      collectRoutes(contract as Record<string, unknown>).flatMap((d) => d.routes.map((r) => r.id)),
    );
    expect([...LEGACY_OUTBOUND].filter((id) => !ids.has(id))).toEqual([]);
  });
});
