import { describe, expect, it } from 'vitest';
import { loadPushRelay, RELAY_TOKEN_HEADER, relayHeaders } from './relay.ts';

const TOKEN = 't'.repeat(43);

describe('loadPushRelay', () => {
  it('is null without the variables and refuses half a configuration', () => {
    expect(loadPushRelay({})).toBeNull();
    expect(() => loadPushRelay({ PUSH_RELAY_URL: 'https://push.example.org' })).toThrow(/together/);
    expect(() => loadPushRelay({ PUSH_RELAY_TOKEN: TOKEN })).toThrow(/together/);
  });

  it('wants https and a long token, and keeps the origin only', () => {
    expect(() =>
      loadPushRelay({ PUSH_RELAY_URL: 'http://push.example.org', PUSH_RELAY_TOKEN: TOKEN }),
    ).toThrow(/https/);
    expect(() =>
      loadPushRelay({ PUSH_RELAY_URL: 'https://push.example.org', PUSH_RELAY_TOKEN: 'short' }),
    ).toThrow(/32/);
    expect(loadPushRelay({ PUSH_RELAY_URL: 'https://push.example.org/', PUSH_RELAY_TOKEN: TOKEN })).toEqual({
      origin: 'https://push.example.org',
      token: TOKEN,
    });
  });
});

describe('relayHeaders', () => {
  const relay = { origin: 'https://push.example.org', token: TOKEN };

  it('adds the token for an endpoint on the relay only', () => {
    expect(relayHeaders(relay, 'https://push.example.org/push/abc')).toEqual({ [RELAY_TOKEN_HEADER]: TOKEN });
    expect(relayHeaders(relay, 'https://fcm.googleapis.com/fcm/send/abc')).toEqual({});
    expect(relayHeaders(relay, 'https://push.example.org.evil.test/push/abc')).toEqual({});
    expect(relayHeaders(relay, 'not a url')).toEqual({});
    expect(relayHeaders(null, 'https://push.example.org/push/abc')).toEqual({});
  });
});
