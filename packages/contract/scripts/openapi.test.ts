// What the generated clients (Swift, Kotlin) need from openapi.json, beyond `openapi:check` (which only
// says the committed file is current): plain integers for paging, nullable types instead of anyOf with null.
import { describe, expect, it } from 'vitest';
import { contactsRoutes } from '../src/api/contacts.ts';
import { buildDocument } from './openapi.ts';

type Json = Record<string, any>;
const doc = buildDocument() as Json;

const param = (path: string, name: string) =>
  (doc.paths[path].get.parameters as Json[]).find((p) => p.name === name)?.schema;

/** Every `anyOf` of exactly one schema and null, with its JSON path. */
function nullableAnyOfs(node: unknown, path = '', out: string[] = []): string[] {
  if (Array.isArray(node)) for (const [i, n] of node.entries()) nullableAnyOfs(n, `${path}[${i}]`, out);
  else if (node && typeof node === 'object') {
    const anyOf = (node as Json).anyOf;
    if (
      Array.isArray(anyOf) &&
      anyOf.length === 2 &&
      anyOf.some((s) => s.type === 'null') &&
      anyOf.some((s) => typeof s.type === 'string' && s.type !== 'null' && s.type !== 'object')
    )
      out.push(path);
    for (const [k, v] of Object.entries(node)) nullableAnyOfs(v, `${path}/${k}`, out);
  }
  return out;
}

describe('openapi.json for client generators', () => {
  it('types the paging parameters as plain integers', () => {
    for (const [path, names] of [
      ['/api/contacts', ['limit', 'offset']],
      ['/api/mail/messages', ['limit', 'offset']],
      ['/api/search', ['limit', 'offset']],
      ['/api/admin/users', ['limit', 'offset']],
      ['/api/notifications', ['limit']],
    ] as const)
      for (const name of names) expect(param(path, name), `${path} ${name}`).toEqual({ type: 'integer' });
  });

  it('gives nullable primitives as a type list, also inside an inlined component', () => {
    const count = doc.components.schemas.Occurrence.properties.recurrence.properties.count;
    expect(count.type).toEqual(['integer', 'null']);
    expect(count.anyOf).toBeUndefined();
    expect(nullableAnyOfs(doc)).toEqual([]);
  });

  it('names the union answers and their variants, instead of AnyOf models', () => {
    const refs = (name: string) =>
      (doc.components.schemas[name].anyOf as Json[]).map((v) => String(v.$ref).split('/').pop()).sort();
    expect(refs('DeviceLoginResponse')).toEqual([
      'DeviceLoginChallenge',
      'DeviceLoginCodeResent',
      'DeviceSignedInBody',
    ]);
    expect(refs('DeviceLoginChallenge')).toEqual([
      'DeviceLoginEmailCode',
      'DeviceLoginEnrol',
      'DeviceLoginTotp',
    ]);
    expect(refs('SendOutcome')).toEqual(['HeldSendResult', 'SendResult']);
    expect(refs('CancelSendResult')).toEqual(['SendCancelled', 'SendNotCancelled']);
    const answer = (path: string) =>
      doc.paths[path].post.responses['200'].content['application/json'].schema.$ref;
    expect(answer('/api/auth/device-login')).toBe('#/components/schemas/DeviceLoginResponse');
    expect(answer('/api/mail/send')).toBe('#/components/schemas/SendOutcome');
    expect(answer('/api/mail/send/{id}/cancel')).toBe('#/components/schemas/CancelSendResult');
  });

  it('declares the idempotency key of a send as an optional header parameter', () => {
    const params = doc.paths['/api/mail/send'].post.parameters as Json[];
    const key = params.find((p) => p.name === 'X-Idempotency-Key');
    expect(key).toMatchObject({ in: 'header', schema: { type: 'string' } });
    expect(key?.required).toBeFalsy();
  });

  it('declares the signature of an image proxy URL, so that a generated client sends it back', () => {
    expect(param('/api/mail/messages/{id}/image', 's')).toEqual({ type: 'string', maxLength: 64 });
  });

  it('declares the AI streams as text/event-stream, with their events as components', () => {
    const ok = (path: string) => doc.paths[path].post.responses['200'].content;
    const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
    expect(Object.keys(ok('/api/ai/chat'))).toEqual(['text/event-stream']);
    expect(ok('/api/ai/chat')['text/event-stream']['x-sse-events']).toEqual({
      delta: ref('SseDelta'),
      search: ref('SseSearch'),
      read: ref('AiRead'),
      found: ref('SseFound'),
      proposal: ref('SseProposal'),
      done: ref('SseDone'),
      error: ref('SseChatError'),
    });
    // ai.run: JSON by default, the stream with `Accept: text/event-stream`.
    expect(Object.keys(ok('/api/ai/run'))).toEqual(['application/json', 'text/event-stream']);
    expect(ok('/api/ai/run')['text/event-stream']['x-sse-events']).toEqual({
      delta: ref('SseDelta'),
      result: ref('AiResult'),
      error: ref('SseError'),
    });
    for (const name of ['SseDelta', 'SseDone', 'SseError', 'SseChatError'])
      expect(doc.components.schemas[name], name).toBeDefined();
  });

  it('declares the request and response headers a client uses', () => {
    const op = (path: string, method = 'get') => doc.paths[path][method];
    const headerParams = (path: string, method = 'get') =>
      (op(path, method).parameters as Json[]).filter((p) => p.in === 'header').map((p) => p.name);
    const attachment = '/api/mail/messages/{id}/attachments/{part}';
    expect(headerParams(attachment)).toEqual(['If-None-Match', 'Range', 'If-Range']);
    expect(headerParams(`${attachment}/thumbnail`)).toEqual(['If-None-Match']);
    expect(headerParams('/api/calendar/public/{token}')).toEqual(['If-None-Match']);
    const upload = (op('/api/mail/attachments', 'post').parameters as Json[])[0];
    expect(upload).toMatchObject({ in: 'header', name: 'X-Filename', required: true });

    expect(Object.keys(op(attachment).responses['206'].headers)).toContain('Content-Range');
    expect(op(attachment).responses['200'].headers.ETag.required).toBeFalsy();
    expect(op('/api/calendar/public/{token}').responses['304'].headers.ETag).toBeDefined();
    // Every 429 says when to come back.
    for (const [path, ops] of Object.entries(doc.paths as Json))
      for (const [method, o] of Object.entries(ops as Json)) {
        const tooMany = (o as Json).responses['429'];
        if (tooMany) expect(tooMany.headers?.['Retry-After'], `${method} ${path}`).toBeDefined();
      }
  });

  it('documents the starred filter of the mail list', () => {
    expect(param('/api/mail/messages', 'starredOnly')).toEqual({ type: 'string' });
  });

  it('keeps reading paging values as the old backend did (text, or a repeated key)', () => {
    const query = contactsRoutes.find((r) => r.id === 'contacts.list')?.query;
    expect(query?.parse({ limit: '20', offset: '40' })).toEqual({ limit: '20', offset: '40' });
    expect(query?.parse({ limit: ['1', '2'] })).toEqual({ limit: ['1', '2'] });
  });

  it('lets an app read an answer of an older server', () => {
    const { schemas } = (buildDocument() as unknown as { components: { schemas: Json } }).components;
    const required = (name: string) => (schemas as Record<string, { required?: string[] }>)[name]?.required;
    expect(required('AutodiscoverResult')).not.toContain('provider');
    expect(required('AutodiscoverResult')).not.toContain('oauthAvailable');
    expect(required('CalendarAccount')).not.toContain('reminders');
    expect(required('AccountSyncStatus') ?? []).not.toContain('last_success_at');
  });
});
