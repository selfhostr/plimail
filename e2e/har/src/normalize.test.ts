import { describe, expect, it } from 'vitest';
import { normalizeHar } from './normalize.ts';

const entry = (over: Record<string, unknown>) => ({
  request: {
    method: 'GET',
    url: 'http://localhost:13000/api/x',
    headers: [{ name: 'Cookie', value: 'sid=abc' }],
  },
  response: {
    status: 200,
    headers: [{ name: 'Set-Cookie', value: 'sid=abc' }],
    content: { mimeType: 'application/json', text: '{}' },
  },
  ...over,
});

describe('normalizeHar', () => {
  it('drops cookies and headers, keeps method, path and status', () => {
    const out = JSON.stringify(normalizeHar({ log: { entries: [entry({})] } }));
    expect(out).not.toMatch(/sid=abc|Cookie/i);
    expect(out).toContain('"/api/x"');
    expect(out).toContain('"status":200');
  });

  it('numbers uuids by first appearance and blanks dates, tokens and secrets', () => {
    const a = '3f2b1c4e-1111-4222-8333-444455556666';
    const b = '9a8b7c6d-1111-4222-8333-444455556666';
    const har = {
      log: {
        entries: [
          entry({
            request: {
              method: 'POST',
              url: `http://h/api/mail/${a}?token=zzz`,
              postData: { mimeType: 'application/json', text: '{"password":"hunter2hunter2","note":"hi"}' },
            },
            response: {
              status: 200,
              content: {
                mimeType: 'application/json',
                text: JSON.stringify({
                  id: a,
                  other: b,
                  again: a,
                  createdAt: '2026-12-01T10:00:00.000Z',
                  receivedAt: 1790000000000,
                  secret: 'JBSWY3DPEHPK3PXP',
                  note: 'abcdefghijklmnopqrstuvwxyz0123456789',
                }),
              },
            },
          }),
        ],
      },
    };
    const text = JSON.stringify(normalizeHar(har, { secrets: ['hunter2hunter2'] }));
    expect(text).toContain('/api/mail/<uuid:1>?token=<redacted>');
    expect(text).toContain('"id":"<uuid:1>"');
    expect(text).toContain('"other":"<uuid:2>"');
    expect(text).toContain('"again":"<uuid:1>"');
    expect(text).toContain('"createdAt":"<date>"');
    expect(text).toContain('"receivedAt":"<time>"');
    expect(text).toContain('"secret":"<redacted>"');
    expect(text).toContain('"note":"<token>"');
    expect(text).not.toContain('hunter2');
  });

  it('blanks a base64url token whatever its first or last character', () => {
    const body = JSON.stringify({ a: `-${'x'.repeat(42)}`, b: `${'y'.repeat(42)}_`, c: 'a-short-one' });
    const out = JSON.stringify(
      normalizeHar({
        log: {
          entries: [
            entry({
              response: { status: 200, content: { mimeType: 'application/json', text: body } },
            }),
          ],
        },
      }),
    );
    expect(out.match(/<token>/g)).toHaveLength(2);
    expect(out).not.toMatch(/xxxx|yyyy/);
    expect(out).toContain('a-short-one');
  });

  it('blanks the IMAP UIDVALIDITY, which the server picks at creation', () => {
    const text = JSON.stringify({ uid_validity: '1796146613', uidValidity: 1796146613, uid: '4' });
    const out = JSON.stringify(
      normalizeHar({
        log: {
          entries: [entry({ response: { status: 200, content: { mimeType: 'application/json', text } } })],
        },
      }),
    );
    expect(out).not.toContain('1796146613');
    expect(out).toContain('"uid":"4"');
  });

  it('numbers a uuid used as an object key like one used as a value', () => {
    const id = '6b5e1892-3bff-4c4f-8e13-e23df7990001';
    const text = JSON.stringify({ byAccount: { [id]: 1 }, id });
    const out = JSON.stringify(
      normalizeHar({
        log: {
          entries: [entry({ response: { status: 200, content: { mimeType: 'application/json', text } } })],
        },
      }),
    );
    expect(out).not.toContain(id);
    expect(out).toContain('"byAccount":{"<uuid:1>":1}');
  });

  it('drops a request that was cut short and the keep-alive frames', () => {
    const cut = entry({ response: { status: -1, content: { mimeType: 'x', text: '' } } });
    const ws = entry({
      request: { method: 'GET', url: 'ws://localhost:13000/ws' },
      response: { status: 101 },
      _webSocketMessages: [
        { type: 'send', opcode: 1, data: '{"type":"ping"}' },
        { type: 'receive', opcode: 1, data: '{"type":"pong"}' },
        { type: 'receive', opcode: 1, data: '{"type":"connected"}' },
      ],
    });
    const out = JSON.stringify(normalizeHar({ log: { entries: [cut, ws] } }, { dropAborted: true }));
    expect(out).not.toContain('/api/x');
    expect(out).not.toMatch(/ping|pong/);
    expect(out).toContain('"type":"connected"');
  });

  it('keeps WebSocket frames as normalized JSON', () => {
    const ws = {
      request: { method: 'GET', url: 'ws://localhost:13000/ws' },
      response: { status: 101 },
      _webSocketMessages: [
        { type: 'receive', opcode: 1, data: '{"type":"new_message","at":"2026-12-01T10:00:00Z"}' },
      ],
    };
    const text = JSON.stringify(normalizeHar({ log: { entries: [entry({}), ws] } }));
    expect(text).toContain('"frames":[{"dir":"receive","data":{"type":"new_message","at":"<date>"}}]');
    expect(text).toContain('ws://{BASE}/ws');
  });

  it('replaces armored PGP blocks, private ones included', () => {
    const block =
      '-----BEGIN PGP PRIVATE KEY BLOCK-----\n\nabc+def/ghi\n-----END PGP PRIVATE KEY BLOCK-----\n';
    const har = {
      log: {
        entries: [
          entry({
            response: {
              status: 200,
              content: { mimeType: 'application/json', text: JSON.stringify({ k: block }) },
            },
          }),
        ],
      },
    };
    const text = JSON.stringify(normalizeHar(har));
    expect(text).toContain('"k":"<pgp-block>');
    expect(text).not.toContain('abc+def');
  });
});
