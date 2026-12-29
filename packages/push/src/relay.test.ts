import { describe, expect, it } from 'vitest';
import { loadPushRelay, RELAY_TOKEN_HEADER, relayEndpoint, relayHeaders } from './relay.ts';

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

describe('PUSH_RELAY_PREVIOUS_URLS', () => {
  const load = (previous: string) =>
    loadPushRelay({
      PUSH_RELAY_URL: 'https://new.example.org',
      PUSH_RELAY_TOKEN: TOKEN,
      PUSH_RELAY_PREVIOUS_URLS: previous,
    });

  it('keeps the origins, once each, without the present one', () => {
    expect(
      load(
        'https://old.example.org/, https://older.example.org,https://old.example.org,https://new.example.org',
      ),
    ).toEqual({
      origin: 'https://new.example.org',
      token: TOKEN,
      previousOrigins: ['https://old.example.org', 'https://older.example.org'],
    });
    expect(load(' , ')).toEqual({ origin: 'https://new.example.org', token: TOKEN });
  });

  it('refuses anything but https, and a former name without a relay, never saying the value', () => {
    for (const bad of ['http://old.example.org', 'old.example.org', 'https://ok.example.org,nope']) {
      expect(() => load(bad)).toThrow(/^PUSH_RELAY_PREVIOUS_URLS must be valid https URLs$/);
    }
    expect(() => loadPushRelay({ PUSH_RELAY_PREVIOUS_URLS: 'https://old.example.org' })).toThrow(/needs/);
  });
});

describe('relayEndpoint', () => {
  const relay = { origin: 'https://new.example.org', previousOrigins: ['https://old.example.org'] };
  const path = `/push/${'a'.repeat(32)}`;

  it('gives the endpoint under the present name, the path unchanged', () => {
    expect(relayEndpoint(relay, `https://old.example.org${path}`)).toBe(`https://new.example.org${path}`);
    expect(relayEndpoint(relay, `https://new.example.org${path}`)).toBe(`https://new.example.org${path}`);
  });

  it('is null for anything else', () => {
    for (const other of [
      `https://other.example.org${path}`,
      `https://old.example.org.evil.test${path}`,
      `http://old.example.org${path}`,
      `https://old.example.org:8443${path}`,
      `https://old.example.org${path}?x=1`,
      'https://old.example.org/elsewhere',
      'nope',
    ]) {
      expect(relayEndpoint(relay, other), other).toBeNull();
    }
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
    expect(relayHeaders(relay, 'https://old.example.org/push/abc')).toEqual({});
  });

  it('adds it under a former name that is set, and under no other', () => {
    const moved = { ...relay, previousOrigins: ['https://old.example.org'] };
    expect(relayHeaders(moved, 'https://old.example.org/push/abc')).toEqual({ [RELAY_TOKEN_HEADER]: TOKEN });
    expect(relayHeaders(moved, 'https://push.example.org/push/abc')).toEqual({ [RELAY_TOKEN_HEADER]: TOKEN });
    for (const other of [
      'https://older.example.org/push/abc',
      'http://old.example.org/push/abc',
      'https://old.example.org:8443/push/abc',
      'https://old.example.org@evil.test/push/abc',
    ]) {
      expect(relayHeaders(moved, other), other).toEqual({});
    }
  });
});
