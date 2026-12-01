import { describe, expect, it } from 'vitest';
import { type ApiCall, toMarkdown, verdict } from './smoke.ts';

const call = (status: number, path: string, method = 'GET'): ApiCall => ({
  method,
  status,
  url: `http://localhost:13300${path}?x=1`,
});
const clean = { pageErrors: [], consoleErrors: [], errorUi: [] };

describe('verdict', () => {
  it('is ok with only successful answers', () => {
    expect(verdict(clean, [call(200, '/api/mail/folders')]).status).toBe('ok');
  });

  it('fails on a 5xx and names it by method and path, without the query', () => {
    const v = verdict(clean, [call(500, '/api/mail/messages')]);
    expect(v.status).toBe('fail');
    expect(v.api5xx).toEqual(['500 GET /api/mail/messages']);
  });

  it('warns on a 4xx', () => {
    expect(verdict(clean, [call(404, '/api/nope')])).toMatchObject({
      status: 'warn',
      api4xx: ['404 GET /api/nope'],
    });
  });

  it('lists an expected answer apart, matched on status, method and path prefix', () => {
    const expected = [{ status: 503, route: 'GET /api/auth/push/vapid-key', why: 'no VAPID key' }];
    const v = verdict(
      clean,
      [call(503, '/api/auth/push/vapid-key'), call(503, '/api/auth/push/vapid-key')],
      expected,
    );
    expect(v).toMatchObject({
      status: 'ok',
      api5xx: [],
      explained: ['503 GET /api/auth/push/vapid-key (no VAPID key)'],
    });
    // Another status or method on the same path is not explained.
    expect(verdict(clean, [call(500, '/api/auth/push/vapid-key')], expected).status).toBe('fail');
    expect(verdict(clean, [call(503, '/api/auth/push/vapid-key', 'POST')], expected).status).toBe('fail');
  });

  it('fails on an exception, an error screen or a broken step, even with clean traffic', () => {
    expect(verdict({ ...clean, pageErrors: ['TypeError: x'] }, []).status).toBe('fail');
    expect(verdict({ ...clean, errorUi: ['Plimail hit an error and stopped'] }, []).status).toBe('fail');
    expect(verdict({ ...clean, error: 'Timeout' }, []).status).toBe('fail');
    expect(verdict({ ...clean, consoleErrors: ['oops'] }, []).status).toBe('warn');
  });
});

describe('toMarkdown', () => {
  it('writes one row per screen with its causes, and escapes pipes', () => {
    const md = toMarkdown([
      {
        screen: 'a | b',
        status: 'ok',
        api4xx: [],
        api5xx: [],
        explained: [],
        pageErrors: [],
        consoleErrors: [],
        errorUi: [],
      },
      {
        screen: 'c',
        status: 'fail',
        api4xx: [],
        api5xx: ['500 GET /api/x'],
        explained: ['409 POST /api/pgp/keys (V1.1)'],
        pageErrors: [],
        consoleErrors: [],
        errorUi: [],
        screenshot: '02-c.png',
      },
    ]);
    expect(md).toContain('# Screen tour: 1 ok, 0 warn, 1 fail');
    expect(md).toContain('| a \\| b | ok |  |  |');
    expect(md).toContain(
      '| c | fail | 500 GET /api/x; explained: 409 POST /api/pgp/keys (V1.1) | 02-c.png |',
    );
  });
});
