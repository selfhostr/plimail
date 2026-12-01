import { describe, expect, it } from 'vitest';
import { buildQuery, CookieJar, HttpClient, readBody } from './http.ts';

describe('CookieJar', () => {
  it('keeps the latest value of each cookie and drops expired ones', () => {
    const jar = new CookieJar();
    jar.store(['sid=a; Path=/; HttpOnly', 'other=x']);
    jar.store(['sid=b; Path=/']);
    expect(jar.header()).toBe('sid=b; other=x');
    jar.store(['sid=; Expires=Thu, 01 Jan 1970 00:00:00 GMT', 'other=y; Max-Age=0']);
    expect(jar.header()).toBeUndefined();
  });
});

describe('buildQuery', () => {
  it('repeats array keys and leaves out null and undefined', () => {
    expect(buildQuery({ a: 1, b: [true, 'x'], c: undefined, d: null })).toBe('?a=1&b=true&b=x');
    expect(buildQuery({})).toBe('');
  });
});

describe('readBody', () => {
  it('parses JSON and keeps any other body as bytes', async () => {
    const json = await readBody(Response.json({ ok: true }));
    expect(json).toEqual({ body: { ok: true }, contentType: 'application/json' });
    const ics = await readBody(
      new Response('BEGIN:VCALENDAR', { headers: { 'content-type': 'text/calendar' } }),
    );
    expect(ics.body).toEqual(new TextEncoder().encode('BEGIN:VCALENDAR'));
    const png = await readBody(
      new Response(new Uint8Array([1, 2]), { headers: { 'content-type': 'image/png' } }),
    );
    expect(png.body).toEqual(new Uint8Array([1, 2]));
    expect((await readBody(new Response(null, { status: 204 }))).body).toBeUndefined();
  });
});

describe('HttpClient raw bodies', () => {
  it('sends the bytes with their own content type', async () => {
    let seen: RequestInit | undefined;
    const client = new HttpClient('http://b', async (_url, init) => {
      seen = init;
      return new Response(null, { status: 204 });
    });
    const bytes = new Uint8Array([137, 80]);
    await client.request('POST', '/api/signature-images', { raw: { bytes, type: 'image/png' } });
    const headers = seen?.headers as Record<string, string> | undefined;
    expect(headers?.['content-type']).toBe('image/png');
    expect(seen?.body).toBe(bytes);
  });
});

describe('HttpClient', () => {
  it('sends the CSRF header, JSON and the cookies it was given', async () => {
    const seen: { url: string; init: RequestInit }[] = [];
    const client = new HttpClient('http://backend/', async (url, init) => {
      seen.push({ url, init });
      return new Response('{}', {
        headers: { 'content-type': 'application/json', 'set-cookie': 'sid=s1; Path=/; HttpOnly' },
      });
    });
    await client.post('/api/auth/login', { username: 'a' });
    await client.get('/api/accounts', { query: { x: 1 } });
    expect(seen[0]?.url).toBe('http://backend/api/auth/login');
    const [first, second] = seen.map((s) => s.init.headers as Record<string, string>);
    expect(first?.['x-requested-with']).toBe('XMLHttpRequest');
    expect(first?.['content-type']).toBe('application/json');
    expect(seen[0]?.init.body).toBe('{"username":"a"}');
    expect(seen[1]?.url).toBe('http://backend/api/accounts?x=1');
    expect(second?.cookie).toBe('sid=s1');
  });
});
