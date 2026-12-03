import { NetworkError, SessionExpiredError } from '@plimail/client';
import { ai } from '@plimail/contract';
import { HttpResponse, http } from 'msw';
import { beforeEach, describe, expect, it } from 'vitest';
import { resetAiMock } from '../../mocks/aiFixtures.ts';
import { server } from '../../mocks/server.ts';
import { AiRunError, runAi, type SseEvent, sseParser } from './run.ts';

beforeEach(() => resetAiMock({}, 0));

function parse(chunks: string[]): SseEvent[] {
  const out: SseEvent[] = [];
  const p = sseParser((e) => out.push(e));
  for (const c of chunks) p.push(c);
  p.end();
  return out;
}

function sse(body: string, status = 200): Response {
  return new HttpResponse(body, { status, headers: { 'Content-Type': 'text/event-stream' } });
}

const path = `*${ai.run.path}`;

describe('sseParser', () => {
  it('reads events split anywhere across chunks', () => {
    expect(
      parse(['event: del', 'ta\ndata: {"text":"Bon', '"}\n', '\nevent: result\r\ndata: {}\r\n\r\n']),
    ).toEqual([
      { event: 'delta', data: '{"text":"Bon"}' },
      { event: 'result', data: '{}' },
    ]);
  });

  it('reads a CRLF split between its CR and its LF as one line end, not two', () => {
    expect(parse(['event: result\r', '\ndata: {}\r', '\n', '\r', '\n'])).toEqual([
      { event: 'result', data: '{}' },
    ]);
    expect(parse(['data: a\r', '\n', '\ndata: b\n\n'])).toEqual([
      { event: 'message', data: 'a' },
      { event: 'message', data: 'b' },
    ]);
  });

  it('joins data lines, skips comments, defaults to message', () => {
    expect(parse([': keep-alive\n\ndata: a\ndata: b\n\n'])).toEqual([{ event: 'message', data: 'a\nb' }]);
  });

  it('flushes a last event that has no blank line after it', () => {
    expect(parse(['event: result\ndata: {}'])).toEqual([{ event: 'result', data: '{}' }]);
  });
});

describe('runAi', () => {
  it('streams the text as it comes, then resolves with the result', async () => {
    const seen: string[] = [];
    const result = await runAi({ action: 'summarize', messageId: 'm1' }, { onText: (t) => seen.push(t) });
    expect(result.action).toBe('summarize');
    expect(result.text).toMatch(/^• Mathieu a relu la PR/);
    expect(seen.length).toBeGreaterThan(3);
    expect(seen[0]?.length).toBeLessThan(result.text.length);
    expect(seen.at(-1)).toBe(result.text);
  });

  it('takes a JSON answer as well', async () => {
    server.use(http.post(path, () => HttpResponse.json({ action: 'fix', text: 'Corrigé.' })));
    const seen: string[] = [];
    expect((await runAi({ action: 'fix', text: 'Corigé.' }, { onText: (t) => seen.push(t) })).text).toBe(
      'Corrigé.',
    );
    expect(seen).toEqual(['Corrigé.']);
  });

  it('sends the mutation header and asks for a stream', async () => {
    let headers: Headers | undefined;
    server.use(
      http.post(path, ({ request }) => {
        headers = request.headers;
        return HttpResponse.json({ action: 'fix', text: '' });
      }),
    );
    await runAi({ action: 'fix', text: 'x' });
    expect(headers?.get('x-requested-with')).toBe('Plimail');
    expect(headers?.get('accept')).toContain('text/event-stream');
  });

  it.each([
    [403, { error: 'off', code: 'ai_disabled' }, 'ai_disabled'],
    [409, { error: 'no key', code: 'ai_not_configured' }, 'ai_not_configured'],
    [429, { error: 'quota', code: 'ai_quota', retryAfter: 120 }, 'ai_quota'],
    [502, { error: 'down', code: 'ai_unreachable' }, 'ai_unreachable'],
    [502, { error: 'bad key', code: 'ai_provider_error' }, 'ai_provider_error'],
  ] as const)('maps %i %o to %s', async (status, body, code) => {
    server.use(http.post(path, () => HttpResponse.json(body, { status })));
    const err = await runAi({ action: 'summarize', messageId: 'm1' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AiRunError);
    expect((err as AiRunError).code).toBe(code);
    if (code === 'ai_quota') expect((err as AiRunError).retryAfter).toBe(120);
  });

  it('reads a gateway timeout as an unreachable provider', async () => {
    server.use(http.post(path, () => new HttpResponse('<html>Gateway Timeout</html>', { status: 504 })));
    const err = await runAi({ action: 'summarize', messageId: 'm1' }).catch((e: unknown) => e);
    expect((err as AiRunError).code).toBe('ai_unreachable');
  });

  it('keeps 401 a session error', async () => {
    server.use(http.post(path, () => HttpResponse.json({ error: 'Unauthorized' }, { status: 401 })));
    await expect(runAi({ action: 'summarize', messageId: 'm1' })).rejects.toBeInstanceOf(SessionExpiredError);
  });

  it('fails on an error event in the middle of the stream', async () => {
    server.use(
      http.post(path, () =>
        sse(
          'event: delta\ndata: {"text":"Début"}\n\nevent: error\ndata: {"error":"gone","code":"ai_unreachable"}\n\n',
        ),
      ),
    );
    const seen: string[] = [];
    const err = await runAi({ action: 'summarize', messageId: 'm1' }, { onText: (t) => seen.push(t) }).catch(
      (e: unknown) => e,
    );
    expect(seen).toEqual(['Début']);
    expect((err as AiRunError).code).toBe('ai_unreachable');
  });

  it('fails on a stream cut before its result, rather than passing a part for the whole', async () => {
    server.use(http.post(path, () => sse('event: delta\ndata: {"text":"Début"}\n\n')));
    const err = await runAi({ action: 'summarize', messageId: 'm1' }).catch((e: unknown) => e);
    expect((err as AiRunError).code).toBe('ai_unreachable');
  });

  it('refuses a result that breaks the contract', async () => {
    server.use(http.post(path, () => HttpResponse.json({ action: 'summarize', text: 42 })));
    const err = await runAi({ action: 'summarize', messageId: 'm1' }).catch((e: unknown) => e);
    expect((err as AiRunError).code).toBe('unknown');
  });

  it('reports a request that never got an answer', async () => {
    server.use(http.post(path, () => HttpResponse.error()));
    await expect(runAi({ action: 'summarize', messageId: 'm1' })).rejects.toBeInstanceOf(NetworkError);
  });
});
