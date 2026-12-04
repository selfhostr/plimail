import type { RouteContract } from '@plimail/contract';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { HttpResponse } from './http.ts';
import { checkInput, checkResponse, checkResponseHeaders, checkUnauthenticated } from './validate.ts';

const route: RouteContract = {
  id: 'mail.get',
  method: 'GET',
  path: '/api/mail/messages/:id',
  auth: 'session',
  params: z.object({ id: z.uuid() }),
  query: z.object({ limit: z.coerce.number().int().optional() }),
  body: z.object({ read: z.boolean() }),
  responses: { 200: z.object({ id: z.string() }), 404: z.object({ error: z.string() }) },
  spec: 'specs/api/mail-read.md#mailget',
};

const res = (status: number, body: unknown): HttpResponse => ({
  status,
  body,
  headers: new Headers(),
  contentType: 'application/json',
});

describe('checkInput', () => {
  it('checks params and query as the strings the server sees', () => {
    const id = '0b6f1f7e-3c9d-4c55-9a43-6a7c3e1f2b10';
    expect(checkInput(route, { params: { id }, query: { limit: 5 }, body: { read: true } })).toEqual({
      ok: true,
    });
    const bad = checkInput(route, { params: { id: '12' }, body: { read: 'yes' } });
    expect(bad.ok).toBe(false);
    expect(!bad.ok && bad.problems.join('\n')).toMatch(/request params id[\s\S]*request body read/);
  });
});

describe('checkResponse', () => {
  it('passes a documented success that matches its schema', () => {
    expect(checkResponse(route, res(200, { id: 'x', extra: 1 }))).toEqual({ ok: true });
  });

  it('fails a body that breaks the schema', () => {
    const check = checkResponse(route, res(200, { id: 3 }));
    expect(!check.ok && check.problems[0]).toMatch(/response 200 id/);
  });

  it('fails a status the contract does not document', () => {
    const check = checkResponse(route, res(500, { error: 'x' }), 500);
    expect(!check.ok && check.problems.join()).toMatch(/not documented/);
  });

  it('wants a success unless the fixture expects an error', () => {
    expect(checkResponse(route, res(404, { error: 'gone' })).ok).toBe(false);
    expect(checkResponse(route, res(404, { error: 'gone' }), 404)).toEqual({ ok: true });
    expect(checkResponse(route, res(200, { id: 'x' }), 404).ok).toBe(false);
  });
});

describe('checkUnauthenticated', () => {
  it('wants a 401 with an error body', () => {
    expect(checkUnauthenticated(route, res(401, { error: 'Not authenticated' }))).toEqual({ ok: true });
    expect(checkUnauthenticated(route, res(200, {})).ok).toBe(false);
    expect(checkUnauthenticated(route, res(401, 'nope')).ok).toBe(false);
  });
});

describe('headers', () => {
  const download: RouteContract = {
    ...route,
    headers: z.object({ 'X-Filename': z.string(), 'If-None-Match': z.string().optional() }),
    responseHeaders: { 200: z.object({ ETag: z.string() }) },
  };
  it('matches the contract spelling whatever the case of the name', () => {
    const id = '00000000-0000-4000-8000-000000000000';
    const input = { params: { id }, body: { read: true } };
    expect(checkInput(download, { ...input, headers: { 'x-filename': 'a.txt' } }).ok).toBe(true);
    expect(checkInput(download, input).ok).toBe(false);
    const ok = { ...res(200, { id }), headers: new Headers({ etag: '"1"' }) };
    expect(checkResponseHeaders(download, ok)).toEqual({ ok: true });
    expect(checkResponseHeaders(download, { ...ok, headers: new Headers() }).ok).toBe(false);
  });
});
