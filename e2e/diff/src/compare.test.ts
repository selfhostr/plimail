import { WsNewMessagePreview } from '@plimail/contract';
import { describe, expect, it } from 'vitest';
import { droppedNewMessageFields, explained } from '../explained.ts';
import { explain, pathGlob, type Rule } from './allowlist.ts';
import { compareEntries, diffFrames, diffPair, multistatusAsSet, parseAliases } from './compare.ts';
import { diffRecordings } from './har.ts';
import { diffJson } from './json.ts';
import { RouteMatcher } from './routes.ts';
import type { Difference, Entry, Json } from './types.ts';

const matcher = new RouteMatcher([
  { id: 'mail.getBody', method: 'GET', path: '/api/mail/messages/:id/body' },
  { id: 'mail.bulkMove', method: 'POST', path: '/api/mail/messages/bulk-move' },
  { id: 'mail.getMessage', method: 'POST', path: '/api/mail/messages/:id' },
  { id: 'accounts.list', method: 'GET', path: '/api/accounts' },
  { id: 'mail.list', method: 'GET', path: '/api/mail/messages' },
]);

const get = (url: string, responseBody: Entry['responseBody'], status = 200): Entry => ({
  method: 'GET',
  url,
  status,
  responseBody,
  responseType: 'application/json',
});

describe('RouteMatcher', () => {
  it('keys a request by method, contract path and query names', () => {
    expect(matcher.match('GET', '/api/mail/messages/<uuid:3>/body')).toMatchObject({
      key: 'GET /api/mail/messages/:id/body',
      routeId: 'mail.getBody',
    });
    expect(matcher.match('GET', '/api/mail/messages?offset=0&limit=50').key).toBe(
      'GET /api/mail/messages?limit&offset',
    );
    expect(matcher.match('GET', 'ws://{BASE}/ws').key).toBe('WS /ws');
  });

  it('prefers the literal route over a parametrized one, and makes up a key for unknown paths', () => {
    expect(matcher.match('POST', '/api/mail/messages/bulk-move').routeId).toBe('mail.bulkMove');
    expect(matcher.match('DELETE', '/api/things/<uuid:9>/x/12').key).toBe(
      'DELETE /api/things/:param/x/:param',
    );
  });
});

describe('diffJson', () => {
  it('tells keys, types, null vs absent, lengths and values apart', () => {
    const found = diffJson(
      { a: 1, b: null, c: 'x', d: [1, 2], e: { f: true }, gone: 1 },
      { a: '1', c: 'y', d: [1], e: { f: true, g: 2 }, b2: null },
      'response',
    );
    expect(found.map((f) => `${f.path} ${f.kind}`)).toEqual([
      'response.a type',
      'response.b null-vs-absent',
      'response.c value',
      'response.d length',
      'response.e.g extra-key',
      'response.gone missing-key',
      'response.b2 null-vs-absent',
    ]);
  });

  it('pairs id keys by order, whatever the id', () => {
    const a = { byAccount: { '3f2b1c4e-1111-4222-8333-444455556666': 1 } };
    const b = { byAccount: { '9a8b7c6d-1111-4222-8333-444455556666': 2 } };
    expect(diffJson(a, b, 'r').map((f) => `${f.path} ${f.kind}`)).toEqual(['r.byAccount.<id#1> value']);
  });

  it('compares placeholders by class, not by number', () => {
    expect(diffJson({ id: '<uuid:3>', p: '/x/<id:2>' }, { id: '<uuid:7>', p: '/x/<id:1>' }, 'r')).toEqual([]);
    expect(diffJson({ id: '<uuid:3>' }, { id: '<date>' }, 'r')).toHaveLength(1);
  });
});

describe('diffJson, arrays paired by Message-ID', () => {
  const m = (id: string, date: string | null, extra: Record<string, unknown> = {}) => ({
    message_id: id,
    date,
    subject: `s-${id}`,
    ...extra,
  });
  const list = (...ms: ReturnType<typeof m>[]) => ({ messages: ms });
  const show = (a: unknown, b: unknown, opts?: Parameters<typeof diffJson>[4]) =>
    diffJson(a as never, b as never, 'response', [], opts).map((f) => `${f.path} ${f.kind}`);

  it('ignores a permutation of messages that carry the same date', () => {
    const t = '2026-01-01T00:00:00Z';
    const a = list(m('<1@x>', t), m('<2@x>', t), m('<3@x>', t));
    const b = list(m('<3@x>', t), m('<1@x>', t), m('<2@x>', t));
    expect(show(a, b)).toEqual([]);
  });

  it('compares the fields of messages with the same Message-ID, wherever they are', () => {
    const a = list(m('<1@x>', null), m('<2@x>', null, { is_read: false }));
    const b = list(m('<2@x>', null, { is_read: true }), m('<1@x>', null));
    expect(show(a, b)).toEqual(['response.messages[].is_read value']);
  });

  it('reports a message only one side lists, apart from the others', () => {
    const t = '2026-01-01T00:00:00Z';
    const a = list(m('<1@x>', t), m('<2@x>', t));
    const b = list(m('<1@x>', t), m('<3@x>', t));
    const found = diffJson(a, b, 'response');
    expect(found.map((f) => `${f.kind} ${f.legacy ?? ''}${f.new ?? ''}`)).toEqual([
      'missing-item <2@x>',
      'extra-item <3@x>',
    ]);
  });

  it('pairs copies of one Message-ID by order of appearance, not by index', () => {
    // Two contract runs append the same seed to one mailbox; their run ids alias to one placeholder.
    const t = '2026-01-01T00:00:00Z';
    const a = list(m('<1@x>', t), m('<2@x>', t), m('<1@x>', t), m('<2@x>', t, { is_read: true }));
    const b = list(m('<2@x>', t), m('<1@x>', t), m('<2@x>', t, { is_read: false }), m('<1@x>', t));
    expect(show(a, b)).toEqual(['response.messages[].is_read value']);
    const found = diffJson(list(m('<1@x>', t), m('<1@x>', t)), list(m('<1@x>', t)), 'response');
    expect(found.map((f) => `${f.kind} ${f.legacy}`)).toEqual(['missing-item <1@x> (2)']);
  });

  it('reports an order the dates do not allow, once', () => {
    const a = list(
      m('<1@x>', '2026-01-03T00:00:00Z'),
      m('<2@x>', '2026-01-02T00:00:00Z'),
      m('<3@x>', '2026-01-01T00:00:00Z'),
    );
    const b = list(
      m('<3@x>', '2026-01-01T00:00:00Z'),
      m('<2@x>', '2026-01-02T00:00:00Z'),
      m('<1@x>', '2026-01-03T00:00:00Z'),
    );
    expect(show(a, b)).toEqual(['response.messages[] order']);
  });

  it('pairs by a declared id field, and falls back to indexes without ids', () => {
    const a = {
      rows: [
        { uid: 'a', v: 1 },
        { uid: 'b', v: 2 },
      ],
    };
    const b = {
      rows: [
        { uid: 'b', v: 2 },
        { uid: 'a', v: 3 },
      ],
    };
    expect(show(a, b, { idFields: ['uid'] })).toEqual(['response.rows[].v value']);
    expect(show(a, b)).toEqual([
      'response.rows[].uid value',
      'response.rows[].v value',
      'response.rows[].uid value',
      'response.rows[].v value',
    ]);
    expect(show({ x: [{ message_id: null }] }, { x: [{ message_id: null }] })).toEqual([]);
  });
});

describe('compareEntries (fabricated HARs)', () => {
  it('pairs by route and order of appearance, whatever the order of the recording', () => {
    const legacy = [
      get('/api/accounts', [{ id: '<uuid:1>' }]),
      get('/api/mail/messages/<uuid:2>/body', { html: 'a' }),
    ];
    const neu = [
      get('/api/mail/messages/<uuid:1>/body', { html: 'a' }),
      get('/api/accounts', [{ id: '<uuid:2>' }]),
    ];
    const cmp = compareEntries(legacy, neu, matcher);
    expect(cmp.pairs).toBe(2);
    expect(cmp.identicalPairs).toBe(2);
    expect(cmp.differences).toEqual([]);
  });

  it('reports a status difference alone, and calls only one side made', () => {
    const legacy = [
      get('/api/accounts', { error: 'boom' }, 500),
      get('/api/accounts', []),
      get('/api/accounts', []),
    ];
    const neu = [
      get('/api/accounts', { error: 'bad' }, 400),
      get('/api/accounts', []),
      get('/api/mail/messages?limit=5', []),
    ];
    const kinds = compareEntries(legacy, neu, matcher).differences.map((d) => `${d.key} ${d.kind}`);
    expect(kinds).toEqual([
      'GET /api/accounts status',
      'GET /api/accounts missing-call',
      'GET /api/mail/messages?limit extra-call',
    ]);
  });

  it('diffs WebSocket frames by type: missing types and shapes, not counts or values', () => {
    const ws = (frames: Entry['frames']): Entry => ({
      method: 'GET',
      url: 'ws://{BASE}/ws',
      status: 101,
      frames,
    });
    const legacy = [
      ws([
        { dir: 'receive', data: { type: 'sync_complete', accountId: '<uuid:1>', newCount: 3 } },
        { dir: 'receive', data: { type: 'sync_complete', accountId: '<uuid:1>', newCount: 0 } },
        { dir: 'receive', data: { type: 'account_error', accountId: '<uuid:1>' } },
      ]),
    ];
    const neu = [
      ws([
        { dir: 'receive', data: { type: 'sync_complete', accountId: '<uuid:4>', newCount: '3' } },
        { dir: 'receive', data: { type: 'connected' } },
      ]),
    ];
    const found = compareEntries(legacy, neu, matcher).differences.map((d) => `${d.key} ${d.path} ${d.kind}`);
    expect(found).toEqual([
      'WS receive account_error (event) missing-call',
      'WS receive connected (event) extra-call',
      'WS receive sync_complete frame.newCount type',
    ]);
  });

  it('only reports a missing key once, not for each child of a missing object', () => {
    const f = (data: Entry['frames']) => diffFrames(data ?? [], []);
    expect(f([{ dir: 'receive', data: { type: 'x' } }])).toHaveLength(1);
    const a = [{ dir: 'receive', data: { type: 'x', o: { a: 1, b: { c: 2 } } } }];
    const b = [{ dir: 'receive', data: { type: 'x' } }];
    expect(diffFrames(a, b).map((d) => d.path)).toEqual(['frame.o']);
  });
});

describe('allowlist', () => {
  const legacy = [get('/api/accounts', [{ id: '<uuid:1>', category: 'news', pgp: { ok: true } }])];
  const neu = [get('/api/accounts', [{ id: '<uuid:1>', category: null }])];

  it('explains what a rule matches, and lists the rules that matched nothing', () => {
    const rules: Rule[] = [
      {
        route: 'accounts.list',
        path: 'response[].category',
        kind: 'type',
        new: null,
        reason: 'no categories',
      },
      { route: 'GET /api/nothing', reason: 'stale' },
    ];
    const ex = explain(compareEntries(legacy, neu, matcher).differences, rules);
    expect(ex.unexplained).toBe(1); // pgp
    expect(ex.differences.find((d) => d.path === 'response[].category')?.explainedBy).toBe('no categories');
    expect(ex.unusedRules.map((r) => r.reason)).toEqual(['stale']);
  });

  it('path globs: * is one segment, ** any', () => {
    expect(pathGlob('response.*.pgp').test('response.x.pgp')).toBe(true);
    expect(pathGlob('response.*.pgp').test('response.x.y.pgp')).toBe(false);
    expect(pathGlob('response.**.pgp').test('response[].a.pgp')).toBe(true);
  });

  it('the shipped allowlist explains V1 nulls and V1.1-empty routes, not a lost key', () => {
    const result = diffRecordings(legacy, neu, { rules: explained, matcher });
    // Categories and PGP are implemented: a `category` or `pgp` the new backend lost is reported.
    expect(result.differences.filter((d) => d.explainedBy === undefined).map((d) => d.path)).toEqual([
      'response[].category',
      'response[].pgp',
    ]);
    const lost = diffRecordings([get('/api/accounts', [{ name: 'a' }])], [get('/api/accounts', [{}])], {
      rules: explained,
      matcher,
    });
    expect(lost.unexplained).toBe(1);
    expect(lost.markdown).toContain(
      '| GET /api/accounts | `response[].name` | missing-key | `"a"` | `(absent)` | 1 |',
    );
    const v11 = diffRecordings(
      // A route that is still V1.1-empty: the assistant of the old backend was on, the new answer says off.
      [get('/api/ai/status', { enabled: true, provider: 'openai' })],
      [get('/api/ai/status', { enabled: false, provider: null })],
      {
        rules: explained,
      },
    );
    expect(v11.unexplained).toBe(0);
  });
});

describe('shipped allowlist, run 3 of #22', () => {
  const wsEntry = (items: Json[]): Entry => ({
    method: 'GET',
    url: 'ws://{BASE}/ws',
    status: 101,
    frames: [
      {
        dir: 'receive',
        data: {
          type: 'new_messages',
          messages: items,
          count: items.length,
          alertMessages: items,
          alertCount: 1,
        },
      },
    ],
  });
  const preview = {
    id: '<uuid:1>',
    accountId: '<uuid:2>',
    folder: 'INBOX',
    subject: 's',
    fromName: null,
    fromEmail: 'a@b',
  };

  it('new_messages items may drop what the frontend does not read, never what it reads', () => {
    expect(droppedNewMessageFields.filter((k) => k in WsNewMessagePreview.shape)).toEqual([]);
    const full = { ...preview, uid: 4, parsedHeaders: {}, snippet: 'x', isRead: false };
    const ok = diffRecordings([wsEntry([full])], [wsEntry([preview])], { rules: explained });
    expect(ok.unexplained).toBe(0);
    const { subject: _s, ...noSubject } = preview;
    const lost = diffRecordings([wsEntry([full])], [wsEntry([noSubject])], { rules: explained });
    expect(lost.unexplained).toBe(2); // messages[].subject and alertMessages[].subject
  });

  it('explains counts the old backend has not observed yet, not the other way round', () => {
    const folder = (known: boolean) => ({
      path: 'INBOX',
      total_count: known ? 3 : null,
      unread_count: known ? 1 : null,
      counts_known: known,
      counts_stale: !known,
      server_counts_at: known ? '<date>' : null,
      status_attempt_revision: known ? '2' : null,
    });
    const url = '/api/accounts/<uuid:1>/folders';
    const ahead = diffRecordings([get(url, [folder(false)])], [get(url, [folder(true)])], {
      rules: explained,
    });
    expect(ahead.unexplained).toBe(0);
    const behind = diffRecordings([get(url, [folder(true)])], [get(url, [folder(false)])], {
      rules: explained,
    });
    expect(behind.unexplained).toBe(6);
  });
});

describe('WebDAV multistatus, compared as a set of responses', () => {
  const card = (uid: string, etag: string) =>
    `<d:response><d:href>/carddav/<uuid:1>/<uuid:2>/${uid}.vcf</d:href><d:propstat><d:prop><d:getetag>"${etag}"</d:getetag></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`;
  const ms = (...responses: string[]) =>
    `<?xml version="1.0" encoding="utf-8"?>\n<d:multistatus xmlns:d="DAV:">${responses.join('')}<d:sync-token>http://x/sync/3</d:sync-token></d:multistatus>`;
  const dav = (body: string): Entry => ({
    method: 'REPORT',
    url: '/carddav/<uuid:1>/<uuid:2>/',
    status: 207,
    responseBody: body,
    responseType: 'application/xml',
  });
  const label = { source: 'contract' as const, key: 'REPORT /carddav/:userId/:bookId/' };

  it('ignores the order of the responses (G2 run 4, sync-collection and addressbook-query)', () => {
    const a = ms(card('run', '1'), card('sender', '2'));
    const b = ms(card('sender', '2'), card('run', '1'));
    expect(multistatusAsSet(a)).toBe(multistatusAsSet(b));
    expect(diffPair(label, dav(a), dav(b))).toEqual([]);
  });

  it('still reports a response that differs, one only one side has, and any other text', () => {
    const a = ms(card('run', '1'), card('sender', '2'));
    expect(diffPair(label, dav(a), dav(ms(card('sender', '3'), card('run', '1'))))).toHaveLength(1);
    expect(diffPair(label, dav(a), dav(ms(card('run', '1'))))).toHaveLength(1);
    expect(multistatusAsSet('b a')).toBe('b a');
    const other =
      '<D:multistatus xmlns:D="DAV:"><D:response>b</D:response><D:response>a</D:response></D:multistatus>';
    expect(multistatusAsSet(other)).toBe(
      '<D:multistatus xmlns:D="DAV:"><D:response>a</D:response><D:response>b</D:response></D:multistatus>',
    );
  });
});

describe('allowlist, times', () => {
  it('explains no more differences than `times`', () => {
    const rule: Rule = { route: 'GET /api/x', kind: 'extra-call', times: 1, reason: 'once' };
    const extra = (): Difference => ({
      source: 'har',
      key: 'GET /api/x',
      path: '(call)',
      kind: 'extra-call',
    });
    expect(explain([extra()], [rule]).unexplained).toBe(0);
    expect(explain([extra(), extra()], [rule]).unexplained).toBe(1);
  });
});

describe('shipped allowlist, G2 run 4 (issue #49)', () => {
  const contract = (c: string, routeId: string, path: string, legacy: Json, neu: Json): Difference => ({
    source: 'contract',
    key: '(contract)',
    routeId,
    case: c,
    path,
    kind: 'value',
    legacy,
    new: neu,
  });
  const unexplained = (d: Difference[]) => explain(d, explained).unexplained;

  it('calendar.addAccount [not CalDAV]: the same refusal at any address, not another error', () => {
    const msg = (s: string) => `Could not reach the CalDAV server: connect ${s}`;
    const add = (a: string, b: string) =>
      contract('calendar.addAccount [not CalDAV]', 'calendar.addAccount', 'response.error', msg(a), msg(b));
    expect(unexplained([add('ECONNREFUSED 172.17.0.1:8025', 'ECONNREFUSED host.docker.internal:8025')])).toBe(
      0,
    );
    expect(unexplained([add('ECONNREFUSED 172.17.0.1:8025', 'ETIMEDOUT host.docker.internal:8025')])).toBe(1);
    // Another case of the route keeps its message compared.
    const ok = contract(
      'calendar.addAccount [ok]',
      'calendar.addAccount',
      'response.error',
      msg('ECONNREFUSED a:1'),
      msg('ECONNREFUSED b:1'),
    );
    expect(unexplained([ok])).toBe(1);
  });

  it('accounts.reindex: one side still on the first pass of the new account, either side', () => {
    const r = (a: Json, b: Json) =>
      contract('accounts.reindex [ok]', 'accounts.reindex', 'response.alreadyRunning', a, b);
    expect(unexplained([r(false, true)])).toBe(0);
    // G2 run 5: the old backend was the one still running its first pass.
    expect(unexplained([r(true, false)])).toBe(0);
    expect(unexplained([r(false, null)])).toBe(1);
  });

  it('login page calls cut by the navigation: a body on one side only, never a different body', () => {
    const cut = diffRecordings(
      [
        get('/api/passkeys/status', { available: true }),
        get('/api/auth/registration-status', { open: false }),
        get('/api/auth/oidc/providers', undefined),
        { method: 'POST', url: '/api/passkeys/login/options', status: 200, responseBody: { options: {} } },
      ],
      [
        get('/api/passkeys/status', undefined),
        get('/api/auth/registration-status', undefined),
        get('/api/auth/oidc/providers', []),
      ],
      { rules: explained },
    );
    expect(cut.unexplained).toBe(0);
    const changed = diffRecordings(
      [get('/api/passkeys/status', { available: true })],
      [get('/api/passkeys/status', { available: false })],
      { rules: explained },
    );
    expect(changed.unexplained).toBe(1);
    // G2 run 5: the passkey autofill request sent, then cut by the navigation on one side.
    const sent = (body: Json | undefined) => ({
      method: 'POST',
      url: '/api/passkeys/login/options',
      status: 200,
      responseBody: body,
    });
    expect(diffRecordings([sent({ options: {} })], [sent(undefined)], { rules: explained }).unexplained).toBe(
      0,
    );
    const options = { method: 'POST', url: '/api/passkeys/login/options', status: 200 };
    expect(diffRecordings([options, options], [], { rules: explained }).unexplained).toBe(1);
  });

  it('a first badge the new side has already counted, not one it lost', () => {
    const counts = (total: number) => get('/api/mail/unread-counts', { total });
    expect(diffRecordings([counts(0)], [counts(4)], { rules: explained }).unexplained).toBe(0);
    expect(diffRecordings([counts(4)], [counts(0)], { rules: explained }).unexplained).toBe(1);
    expect(diffRecordings([counts(2)], [counts(4)], { rules: explained }).unexplained).toBe(1);
  });

  it('a message listed read by the old reload and unread by the earlier new one, not the reverse', () => {
    const list = (isRead: boolean) =>
      get('/api/mail/messages?folder=INBOX', { messages: [{ message_id: '<a@x>', is_read: isRead }] });
    expect(diffRecordings([list(true)], [list(false)], { rules: explained }).unexplained).toBe(0);
    expect(diffRecordings([list(false)], [list(true)], { rules: explained }).unexplained).toBe(1);
  });

  it('Sent cached after the new sync: 0 then 1 only', () => {
    const url = '/api/accounts/<uuid:1>/folders';
    const sent = (n: number) => get(url, [{ path: 'Sent', cached_total_count: n }]);
    expect(diffRecordings([sent(0)], [sent(1)], { rules: explained }).unexplained).toBe(0);
    expect(diffRecordings([sent(1)], [sent(0)], { rules: explained }).unexplained).toBe(1);
    expect(diffRecordings([sent(0)], [sent(2)], { rules: explained }).unexplained).toBe(1);
  });

  it('one extra invitations call, not two, and never a missing one', () => {
    const inv = get('/api/calendar/invitations', []);
    expect(diffRecordings([inv], [inv, inv], { rules: explained }).unexplained).toBe(0);
    expect(diffRecordings([inv], [inv, inv, inv], { rules: explained }).unexplained).toBe(1);
    expect(diffRecordings([inv, inv], [inv], { rules: explained }).unexplained).toBe(1);
  });

  it('after the logout: its body cut on one side, and one more status call of the login page only', () => {
    const logout = (body: Json | undefined) => ({
      method: 'POST',
      url: '/api/auth/logout',
      status: 200,
      responseBody: body,
    });
    const body = { ok: true, endSessionUrl: null };
    expect(diffRecordings([logout(undefined)], [logout(body)], { rules: explained }).unexplained).toBe(0);
    expect(
      diffRecordings([logout(body)], [logout({ ok: true, endSessionUrl: 'x' })], { rules: explained })
        .unexplained,
    ).toBe(1);
    const status = get('/api/passkeys/status', { available: true });
    expect(diffRecordings([status], [status, status], { rules: explained }).unexplained).toBe(0);
    expect(diffRecordings([status], [status, status, status], { rules: explained }).unexplained).toBe(1);
  });

  // G2 run 9: routes and a query that the old backend does not have.
  const status = (c: string, routeId: string, legacy: Json, neu: Json): Difference => ({
    source: 'contract',
    key: '(contract)',
    routeId,
    case: c,
    path: 'status',
    kind: 'status',
    legacy,
    new: neu,
  });

  it('own sessions and security log: the old 404 only', () => {
    expect(unexplained([status('auth.sessions [ok]', 'auth.sessions', 404, 200)])).toBe(0);
    expect(unexplained([status('auth.events [bad date]', 'auth.events', 404, 400)])).toBe(0);
    expect(unexplained([status('auth.sessions [ok]', 'auth.sessions', 200, 500)])).toBe(1);
    const html = (path: string, kind: Difference['kind'], legacy: Json, neu: Json): Difference => ({
      ...status('auth.revokeSession [unknown handle]', 'auth.revokeSession', legacy, neu),
      path,
      kind,
    });
    expect(unexplained([html('content-type', 'content-type', 'text/html', 'application/json')])).toBe(0);
    expect(unexplained([html('response', 'type', '<!DOCTYPE html>\n<html>', { error: 'x' })])).toBe(0);
    expect(unexplained([html('content-type', 'content-type', 'application/json', 'text/html')])).toBe(1);
  });

  it('inline preview: the text file refused, nothing else', () => {
    const c = 'mail.getAttachment [text inline refused]';
    expect(unexplained([status(c, 'mail.getAttachment', 200, 415)])).toBe(0);
    expect(unexplained([status(c, 'mail.getAttachment', 200, 500)])).toBe(1);
    expect(unexplained([status('mail.getAttachment [text]', 'mail.getAttachment', 200, 415)])).toBe(1);
  });
});

describe('aliases', () => {
  it('rewrite whole words of the new side only', () => {
    const [[re, to]] = parseAliases('u5=u3') as [[RegExp, string]];
    expect('u5@lab.test /u5/ u55 xu5'.replace(re, to)).toBe('u3@lab.test /u3/ u55 xu5');
    const result = diffRecordings(
      [get('/api/accounts', [{ email: 'u3@lab.test' }])],
      [get('/api/accounts', [{ email: 'u5@lab.test' }])],
      {
        rules: [],
        matcher,
        aliases: parseAliases('u5=u3'),
      },
    );
    expect(result.unexplained).toBe(0);
  });

  it('rewrite a number that is a whole alias, as a number', () => {
    const result = diffRecordings(
      [get('/api/accounts', [{ imap_port: 21143, note: 'port 21143' }])],
      [get('/api/accounts', [{ imap_port: 1143, note: 'port 1143' }])],
      { rules: [], matcher, aliases: parseAliases('1143=21143') },
    );
    expect(result.unexplained).toBe(0);
  });
});

describe('shipped allowlist, G2 run 5 (issue #49): the recovery address confirmed by a link (#153)', () => {
  const unexplained = (d: Difference[]) => explain(d, explained).unexplained;
  const status = (c: string, routeId: string, legacy: number, neu: number): Difference => ({
    source: 'contract',
    key: '(contract)',
    routeId,
    case: c,
    path: 'status',
    kind: 'status',
    legacy,
    new: neu,
  });

  it('pendingEmail is a new field, null or a string, never one the old backend had', () => {
    const url = '/api/auth/profile/recovery-email';
    const rules = { rules: explained };
    expect(
      diffRecordings([get(url, { email: null })], [get(url, { email: null, pendingEmail: null })], rules)
        .unexplained,
    ).toBe(0);
    expect(
      diffRecordings([get(url, { email: null })], [get(url, { email: null, pendingEmail: 'a@b.c' })], rules)
        .unexplained,
    ).toBe(0);
    expect(
      diffRecordings([get(url, { email: 'a@b.c' })], [get(url, { email: null, pendingEmail: null })], rules)
        .unexplained,
    ).toBe(1);
  });

  it('the confirmation routes are new: the old SPA page or 404 against any answer of ours', () => {
    expect(
      unexplained([
        status('auth.recoveryEmailConfirmPage [unknown token]', 'auth.recoveryEmailConfirmPage', 200, 400),
      ]),
    ).toBe(0);
    expect(
      unexplained([
        status('auth.confirmRecoveryEmail [unknown token]', 'auth.confirmRecoveryEmail', 404, 400),
      ]),
    ).toBe(0);
    // Another status on the old side is not the missing route.
    expect(
      unexplained([
        status('auth.confirmRecoveryEmail [unknown token]', 'auth.confirmRecoveryEmail', 200, 400),
      ]),
    ).toBe(1);
  });
});

describe('shipped allowlist, G2 run 8: new routes of the new frontend, the shared box u5', () => {
  const unexplained = (d: Difference[]) => explain(d, explained).unexplained;
  const status = (c: string, routeId: string, legacy: number, neu: number): Difference => ({
    source: 'contract',
    key: '(contract)',
    routeId,
    case: c,
    path: 'status',
    kind: 'status',
    legacy,
    new: neu,
  });

  it('mail.renderBody (#233): the old 404 against any answer of ours, not another old status', () => {
    expect(unexplained([status('mail.renderBody [html, dark]', 'mail.renderBody', 404, 200)])).toBe(0);
    expect(unexplained([status('mail.renderBody [html, dark]', 'mail.renderBody', 200, 500)])).toBe(1);
  });

  it('mail.messageByMessageId (#232): the old "Invalid message ID" 400, not another old status', () => {
    const c = 'mail.messageByMessageId [unknown]';
    expect(unexplained([status(c, 'mail.messageByMessageId', 400, 404)])).toBe(0);
    expect(unexplained([status(c, 'mail.messageByMessageId', 200, 404)])).toBe(1);
  });

  it('calendar.listInvitations [auto]: one invitation more on the new side, once, never one less', () => {
    const item = (kind: 'extra-item' | 'missing-item'): Difference => ({
      source: 'contract',
      key: '(contract)',
      routeId: 'calendar.listInvitations',
      case: 'calendar.listInvitations [auto]',
      path: 'response.invitations[]',
      kind,
      ...(kind === 'extra-item' ? { new: '<uuid> (2)' } : { legacy: '<uuid> (2)' }),
    });
    expect(unexplained([item('extra-item')])).toBe(0);
    expect(unexplained([item('extra-item'), item('extra-item')])).toBe(1);
    expect(unexplained([item('missing-item')])).toBe(1);
  });
});

describe('shipped allowlist, G2 run 5 (issue #49): ManageSieve without STARTTLS in the lab', () => {
  const unexplained = (d: Difference[]) => explain(d, explained).unexplained;
  const diff = (
    routeId: string,
    path: string,
    kind: Difference['kind'],
    legacy: Json | undefined,
    neu: Json | undefined,
  ): Difference => ({
    source: 'contract',
    key: '(contract)',
    routeId,
    case: routeId,
    path,
    kind,
    legacy,
    new: neu,
  });

  it('the old no_starttls status against the status of the server the new backend reached', () => {
    expect(
      unexplained([
        diff('sieve.status', 'response.supported', 'value', false, true),
        diff('sieve.status', 'response.reason', 'missing-key', 'no_starttls', undefined),
        diff('sieve.status', 'response.scripts', 'extra-key', undefined, []),
        diff('sieve.status', 'response.active', 'null-vs-absent', undefined, null),
        diff('sieve.status', 'response.plimail', 'extra-key', undefined, { exists: false }),
      ]),
    ).toBe(0);
    // The new backend losing Sieve, another refusal reason, or a changed field stays reported.
    expect(unexplained([diff('sieve.status', 'response.supported', 'value', true, false)])).toBe(1);
    expect(unexplained([diff('sieve.status', 'response.reason', 'missing-key', 'timeout', undefined)])).toBe(
      1,
    );
    expect(unexplained([diff('sieve.status', 'response.scripts', 'length', ['a'], [])])).toBe(1);
  });

  it('the writes the old backend refused with 502, only when the new one succeeded', () => {
    for (const id of [
      'sieve.check',
      'sieve.getScript',
      'sieve.saveRules',
      'sieve.saveVacation',
      'sieve.setActive',
    ])
      expect(unexplained([diff(id, 'status', 'status', 502, 200)])).toBe(0);
    expect(unexplained([diff('sieve.saveRules', 'status', 'status', 502, 503)])).toBe(1);
    expect(unexplained([diff('sieve.saveRules', 'status', 'status', 200, 502)])).toBe(1);
  });
});

describe('shipped allowlist, malformed JSON body', () => {
  it('explains the 400 `Invalid JSON body` where the old backend answered 500', () => {
    const post = (status: number, error: string): Entry => ({
      method: 'POST',
      url: '/api/mail/messages/bulk-move',
      status,
      responseBody: { error },
      responseType: 'application/json',
    });
    const result = diffRecordings([post(500, 'Internal server error')], [post(400, 'Invalid JSON body')], {
      rules: explained,
      matcher,
    });
    expect(result.differences.map((d) => d.kind)).toEqual(['status']);
    expect(result.unexplained).toBe(0);
    expect(result.differences[0]?.explainedBy).toContain('Invalid JSON body');
  });
});

describe('allowlist, pair', () => {
  it('explains only the relation the rule names between the two values', () => {
    const rule: Rule = {
      route: 'x',
      pair: (legacy, next) => (next as number) < (legacy as number),
      reason: 'lower',
    };
    const d = (legacy: number, neu: number): Difference => ({
      source: 'contract',
      key: 'x',
      path: 'response.n',
      kind: 'value',
      legacy,
      new: neu,
    });
    expect(explain([d(4, 3)], [rule]).unexplained).toBe(0);
    expect(explain([d(3, 4)], [rule]).unexplained).toBe(1);
  });
});

describe('shipped allowlist, G2 run 10: counts of #273, new routes and checks since run 9', () => {
  const unexplained = (d: Difference[]) => explain(d, explained).unexplained;
  const har = (legacy: Entry[], neu: Entry[]) =>
    diffRecordings(legacy, neu, { rules: explained }).unexplained;
  const contract = (
    c: string,
    path: string,
    kind: Difference['kind'],
    legacy: Json | undefined,
    neu: Json | undefined,
  ): Difference => ({
    source: 'contract',
    key: '(contract)',
    routeId: c.replace(/ \[.*$/, ''),
    case: c,
    path,
    kind,
    legacy,
    new: neu,
  });

  it('a badge one lower on the new side (the change just made), not higher, not two lower', () => {
    const counts = (total: number) => get('/api/mail/unread-counts', { total });
    expect(har([counts(4)], [counts(3)])).toBe(0);
    expect(har([counts(3)], [counts(4)])).toBe(1);
    expect(har([counts(4)], [counts(2)])).toBe(1);
    const inbox = (n: number) => get('/api/accounts/<uuid:1>/folders', [{ path: 'INBOX', unread_count: n }]);
    expect(har([inbox(3)], [inbox(2)])).toBe(0);
    expect(har([inbox(2)], [inbox(3)])).toBe(1);
  });

  it('one more or one less call of the login page after the logout, once per route', () => {
    const page = [get('/api/auth/registration-status', {}), get('/api/auth/oidc/providers', [])];
    expect(har([...page, ...page], page)).toBe(0);
    expect(har([...page, ...page, ...page], page)).toBe(2);
  });

  it('two more badge calls at most, never a missing one', () => {
    const c = get('/api/mail/unread-counts', { total: 1 });
    expect(har([c], [c, c, c])).toBe(0);
    expect(har([c], [c, c, c, c])).toBe(1);
    expect(har([c, c], [c])).toBe(1);
  });

  it('STATUS counters of the journey differ, "0" against a count is still compared', () => {
    const rev = (r: string) =>
      get('/api/accounts/<uuid:1>/folders', [{ path: 'INBOX', status_attempt_revision: r }]);
    expect(har([rev('8')], [rev('2')])).toBe(0);
    expect(har([rev('2')], [rev('0')])).toBe(1);
  });

  it('new routes: the old 404 page or a case it could not run, not another old answer', () => {
    expect(unexplained([contract('sync.status [ok]', 'status', 'status', 404, 200)])).toBe(0);
    expect(
      unexplained([contract('calendar.deleteCalendar [created by the run]', 'status', 'status', 0, 200)]),
    ).toBe(0);
    expect(unexplained([contract('accounts.test [lab server]', 'status', 'status', 200, 500)])).toBe(1);
    const html = '<!DOCTYPE html>\n<html lang="en">';
    expect(
      unexplained([contract('calendar.addInvitation [gone]', 'response', 'type', html, { error: 'x' })]),
    ).toBe(0);
    expect(
      unexplained([
        contract(
          'mail.renderBody [unknown id]',
          'content-type',
          'content-type',
          'text/html',
          'application/json',
        ),
      ]),
    ).toBe(0);
    expect(
      unexplained([
        contract('mail.renderBody [ok]', 'content-type', 'content-type', 'text/html', 'application/json'),
      ]),
    ).toBe(1);
  });

  it('checks of the new backend, each only in its own direction', () => {
    expect(
      unexplained([contract('auth.patchPreferences [bad weekStart]', 'status', 'status', 200, 400)]),
    ).toBe(0);
    expect(unexplained([contract('auth.patchPreferences [ok]', 'status', 'status', 200, 400)])).toBe(1);
    expect(
      unexplained([contract('auth.updateRecoveryEmail [wrong password]', 'status', 'status', 200, 403)]),
    ).toBe(0);
    expect(unexplained([contract('dav.putCard [not a vCard]', 'status', 'status', 204, 400)])).toBe(0);
    expect(unexplained([contract('dav.putCard [not a vCard]', 'status', 'status', 204, 500)])).toBe(1);
    expect(unexplained([contract('sieve.check [not a script]', 'status', 'status', 502, 422)])).toBe(0);
    expect(unexplained([contract('sieve.check [not a script]', 'status', 'status', 502, 500)])).toBe(1);
    expect(
      unexplained([contract('mail.getAttachment [svg inline refused]', 'status', 'status', 200, 415)]),
    ).toBe(0);
    const svg = (neu: string) =>
      contract('mail.getAttachment [svg]', 'content-type', 'content-type', 'image/svg+xml', neu);
    expect(unexplained([svg('application/octet-stream')])).toBe(0);
    expect(unexplained([svg('text/html')])).toBe(1);
  });

  it('the reply to an invitation already added, and the first sync stamp, in one direction only', () => {
    const reply = (kind: Difference['kind']) =>
      contract('calendar.replyInvitation [mail invitation]', 'response.eventId', kind, '<uuid:2>', undefined);
    expect(unexplained([reply('missing-key')])).toBe(0);
    expect(unexplained([reply('value')])).toBe(1);
    const stamp = (legacy: Json, neu: Json) =>
      contract('accounts.update', 'response.last_sync', 'type', legacy, neu);
    expect(unexplained([stamp('<date>', null)])).toBe(0);
    expect(unexplained([stamp(null, '<date>')])).toBe(1);
  });
});

describe('shipped allowlist, G2 run 11: new routes, synced folders, engine search', () => {
  const contract = (
    c: string,
    path: string,
    kind: Difference['kind'],
    legacy: Json | undefined,
    neu: Json | undefined,
  ): Difference => ({
    source: 'contract',
    key: '(contract)',
    routeId: c.replace(/ \[.*$/, ''),
    case: c,
    path,
    kind,
    legacy,
    new: neu,
  });
  const unexplained = (d: Difference[]) => explain(d, explained).unexplained;

  it('new routes: the old 404 page only', () => {
    expect(unexplained([contract('totp.recoveryCodes [wrong password]', 'status', 'status', 404, 403)])).toBe(
      0,
    );
    expect(unexplained([contract('calendar.dueReminders [ok]', 'status', 'status', 404, 200)])).toBe(0);
    expect(unexplained([contract('accounts.setSyncedFolders [ok]', 'status', 'status', 200, 500)])).toBe(1);
    const html = '<!DOCTYPE html>\n<html lang="en">';
    expect(
      unexplained([
        contract('calendar.getEventReminders [not found]', 'response', 'type', html, { error: 'x' }),
      ]),
    ).toBe(0);
    expect(
      unexplained([
        contract(
          'calendar.getEventReminders [not found]',
          'response',
          'type',
          { error: 'y' },
          { error: 'x' },
        ),
      ]),
    ).toBe(1);
  });

  it('the synced flag of a folder, a boolean only', () => {
    const folders = (synced?: Json) =>
      get('/api/accounts/<uuid:1>/folders', [{ path: 'INBOX', ...(synced === undefined ? {} : { synced }) }]);
    expect(diffRecordings([folders()], [folders(true)], { rules: explained }).unexplained).toBe(0);
    expect(diffRecordings([folders()], [folders('yes')], { rules: explained }).unexplained).toBe(1);
  });

  it('a short word finds more on the new side, never less', () => {
    const msg = '<invitation.<run>@contract.plimail.test>';
    const d = (c: string, kind: Difference['kind']) =>
      contract(c, 'response.messages[]', kind, undefined, msg);
    expect(unexplained([d('search.messages [two-letter word]', 'extra-item')])).toBe(0);
    expect(unexplained([d('search.messages [stop word]', 'extra-item')])).toBe(1);
    expect(unexplained([d('search.messages [two-letter word]', 'missing-item')])).toBe(1);
    expect(unexplained([d('search.messages [subject operator]', 'extra-item')])).toBe(1);
  });
});

describe('shipped allowlist, G2 run 12: AI, notifications, notification folders, minute budgets', () => {
  const contract = (
    c: string,
    path: string,
    kind: Difference['kind'],
    legacy: Json | undefined,
    neu: Json | undefined,
  ): Difference => ({
    source: 'contract',
    key: '(contract)',
    routeId: c.replace(/ \[.*$/, ''),
    case: c,
    path,
    kind,
    legacy,
    new: neu,
  });
  const unexplained = (d: Difference[]) => explain(d, explained).unexplained;

  it('new routes: the old 404 page, with or without a session', () => {
    expect(unexplained([contract('notifications.list [ok]', 'status', 'status', 404, 200)])).toBe(0);
    expect(unexplained([contract('ai.run [no session]', 'status', 'status', 404, 401)])).toBe(0);
    expect(unexplained([contract('notifications.list [ok]', 'status', 'status', 200, 500)])).toBe(1);
    expect(unexplained([contract('accounts.list', 'status', 'status', 404, 200)])).toBe(1);
  });

  it('notificationFolders, a list of paths only', () => {
    expect(
      unexplained([
        contract('accounts.create', 'response.notificationFolders', 'extra-key', undefined, ['INBOX']),
      ]),
    ).toBe(0);
    expect(
      unexplained([
        contract('accounts.create', 'response.notificationFolders', 'extra-key', undefined, 'INBOX'),
      ]),
    ).toBe(1);
  });

  it('a 429 only on the call past the budget, never on another case', () => {
    const over = 'mail.unsubscribe [over the minute budget]';
    expect(unexplained([contract(over, 'status', 'status', 404, 429)])).toBe(0);
    expect(unexplained([contract('mail.unsubscribe [html]', 'status', 'status', 200, 429)])).toBe(1);
    expect(unexplained([contract(over, 'status', 'status', 200, 429)])).toBe(1);
  });
});

describe('shipped allowlist, G2 run 13: calendar sharing, uploaded attachments', () => {
  const contract = (
    c: string,
    path: string,
    kind: Difference['kind'],
    legacy: Json | undefined,
    neu: Json | undefined,
  ): Difference => ({
    source: 'contract',
    key: '(contract)',
    routeId: c.replace(/ \[.*$/, ''),
    case: c,
    path,
    kind,
    legacy,
    new: neu,
  });
  const unexplained = (d: Difference[]) => explain(d, explained).unexplained;

  it('new routes: the old 404 page, or a case that could not run there', () => {
    expect(unexplained([contract('calendar.addShare [ok]', 'status', 'status', 404, 200)])).toBe(0);
    expect(unexplained([contract('calendar.updateShare [ok]', 'status', 'status', 0, 200)])).toBe(0);
    expect(unexplained([contract('mailSend.uploadAttachment [ok]', 'status', 'status', 404, 201)])).toBe(0);
    expect(
      unexplained([
        contract('mailSend.deleteAttachment [unknown]', 'response', 'type', '<!DOCTYPE html>\n<html>', {
          error: 'Attachment not found',
        }),
      ]),
    ).toBe(0);
    expect(unexplained([contract('calendar.addShare [ok]', 'status', 'status', 200, 500)])).toBe(1);
    expect(unexplained([contract('calendar.listCalendars', 'status', 'status', 404, 200)])).toBe(1);
  });

  it('the public feed: 404 for an unknown token where the old auth middleware said 401', () => {
    const c = 'calendar.publicFeed [unknown token]';
    expect(unexplained([contract(c, 'status', 'status', 401, 404)])).toBe(0);
    expect(unexplained([contract(c, 'status', 'status', 401, 200)])).toBe(1);
  });
});

describe('shipped allowlist, G2 run 14: recurrence, thumbnails, ranges, admin users, reorder bound', () => {
  const contract = (
    c: string,
    path: string,
    kind: Difference['kind'],
    legacy: Json | undefined,
    neu: Json | undefined,
  ): Difference => ({
    source: 'contract',
    key: '(contract)',
    routeId: c.replace(/ \[.*$/, ''),
    case: c,
    path,
    kind,
    legacy,
    new: neu,
  });
  const unexplained = (d: Difference[]) => explain(d, explained).unexplained;

  it('new routes: the old 404 page, or a case that could not run there', () => {
    expect(unexplained([contract('calendar.setEventRecurrence [ok]', 'status', 'status', 404, 200)])).toBe(0);
    expect(unexplained([contract('admin.revokeUserSessions [ok]', 'status', 'status', 0, 200)])).toBe(0);
    expect(
      unexplained([contract('mail.getAttachmentThumbnail [png, 128]', 'status', 'status', 404, 200)]),
    ).toBe(0);
    expect(
      unexplained([
        contract('admin.revokeUserSessions [unknown]', 'response', 'type', '<!DOCTYPE html>\n<html>', {
          error: 'User not found',
        }),
      ]),
    ).toBe(0);
    expect(unexplained([contract('admin.createUser [ok]', 'status', 'status', 200, 500)])).toBe(1);
    expect(unexplained([contract('admin.listUsers', 'status', 'status', 404, 200)])).toBe(1);
  });

  it('attachment ranges: 206 and 416 where the old backend sent the whole file', () => {
    expect(unexplained([contract('mail.getAttachment [range]', 'status', 'status', 200, 206)])).toBe(0);
    expect(
      unexplained([contract('mail.getAttachment [range past the end]', 'status', 'status', 200, 416)]),
    ).toBe(0);
    expect(unexplained([contract('mail.getAttachment [range]', 'status', 'status', 200, 500)])).toBe(1);
    expect(unexplained([contract('mail.getAttachment', 'status', 'status', 200, 206)])).toBe(1);
  });

  it('rules.reorder: only the message of the empty body names the new bound', () => {
    const c = 'rules.reorder [empty body]';
    const old = 'ids must be an array';
    expect(
      unexplained([
        contract(c, 'response.error', 'value', old, 'ids must be an array of at most 1000 rule ids'),
      ]),
    ).toBe(0);
    expect(unexplained([contract(c, 'response.error', 'value', old, 'Internal server error')])).toBe(1);
    expect(unexplained([contract(c, 'status', 'status', 400, 500)])).toBe(1);
  });
});

describe('shipped allowlist, G2 run 15: change feed, device rotation, address verification', () => {
  const diff = (
    source: 'har' | 'contract',
    c: string,
    path: string,
    kind: Difference['kind'],
    legacy: Json | undefined,
    neu: Json | undefined,
  ): Difference => ({
    source,
    key: source === 'har' ? c : '(contract)',
    routeId: source === 'har' ? undefined : c.replace(/ \[.*$/, ''),
    case: source === 'har' ? undefined : c,
    path,
    kind,
    legacy,
    new: neu,
  });
  const unexplained = (d: Difference[]) => explain(d, explained).unexplained;

  it('new routes: the old 404 page, or a case that could not run there', () => {
    expect(unexplained([diff('contract', 'sync.changes [no session]', 'status', 'status', 404, 401)])).toBe(
      0,
    );
    expect(
      unexplained([
        diff('contract', 'auth.deviceRefresh [a device token swaps itself]', 'status', 'status', 0, 200),
      ]),
    ).toBe(0);
    expect(
      unexplained([
        diff(
          'contract',
          'accounts.confirmVerification [not found]',
          'response',
          'type',
          '<!DOCTYPE html>\n<html>',
          {
            error: 'Account not found',
          },
        ),
      ]),
    ).toBe(0);
    expect(unexplained([diff('contract', 'sync.changes [bad cursor]', 'status', 'status', 400, 500)])).toBe(
      1,
    );
    expect(unexplained([diff('contract', 'sync.status', 'status', 'status', 200, 401)])).toBe(1);
  });

  it('accounts: only a boolean `verified` the old side does not have', () => {
    expect(
      unexplained([diff('har', 'POST /api/accounts', 'response.verified', 'extra-key', undefined, false)]),
    ).toBe(0);
    expect(
      unexplained([
        diff('contract', 'accounts.list [auto]', 'response[].verified', 'extra-key', undefined, false),
      ]),
    ).toBe(0);
    expect(
      unexplained([
        diff('contract', 'accounts.list [auto]', 'response[].verified', 'extra-key', undefined, 'yes'),
      ]),
    ).toBe(1);
    expect(
      unexplained([
        diff('contract', 'accounts.list [auto]', 'response[].verified_at', 'extra-key', undefined, false),
      ]),
    ).toBe(1);
    expect(unexplained([diff('har', 'POST /api/accounts', 'response.verified', 'value', true, false)])).toBe(
      1,
    );
  });
});

describe('shipped allowlist, G2 run 14: reply draft hints asked once less', () => {
  const har = (
    path: string,
    kind: Difference['kind'],
    legacy: Json | undefined,
    neu: Json | undefined,
  ): Difference => ({
    source: 'har',
    key: 'POST /api/mail/reply-drafts/indicators',
    routeId: 'mail.replyDraftIndicators',
    path,
    kind,
    legacy,
    new: neu,
  });
  const unexplained = (d: Difference[]) => explain(d, explained).unexplained;
  const no = { exists: false };

  it('one call fewer and the shifted pairs, with no draft on either side', () => {
    expect(
      unexplained([
        har('(call)', 'missing-call', 200, undefined),
        har('request.ids', 'length', 4, 3),
        har('request.ids', 'length', 3, 4),
        har('response.indicators.<id#4>', 'missing-key', no, undefined),
        har('response.indicators.<id#4>', 'extra-key', undefined, no),
      ]),
    ).toBe(0);
  });

  it('still reports a second missing call, a longer gap or a hint that says a draft exists', () => {
    expect(
      unexplained([
        har('(call)', 'missing-call', 200, undefined),
        har('(call)', 'missing-call', 200, undefined),
      ]),
    ).toBe(1);
    expect(unexplained([har('request.ids', 'length', 4, 2)])).toBe(1);
    expect(unexplained([har('response.indicators.<id#4>', 'extra-key', undefined, { exists: true })])).toBe(
      1,
    );
  });
});
