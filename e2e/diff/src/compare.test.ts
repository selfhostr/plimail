import { WsNewMessagePreview } from '@plimail/contract';
import { describe, expect, it } from 'vitest';
import { droppedNewMessageFields, explained } from '../explained.ts';
import { explain, pathGlob, type Rule } from './allowlist.ts';
import { compareEntries, diffFrames, parseAliases } from './compare.ts';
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
    expect(result.unexplained).toBe(0);
    const lost = diffRecordings([get('/api/accounts', [{ name: 'a' }])], [get('/api/accounts', [{}])], {
      rules: explained,
      matcher,
    });
    expect(lost.unexplained).toBe(1);
    expect(lost.markdown).toContain(
      '| GET /api/accounts | `response[].name` | missing-key | `"a"` | `(absent)` | 1 |',
    );
    const v11 = diffRecordings(
      [get('/api/pgp/keys', { keys: [{ id: 1 }] })],
      [get('/api/pgp/keys', { keys: [] })],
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
