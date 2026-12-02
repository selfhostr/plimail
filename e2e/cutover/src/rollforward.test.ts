import { describe, expect, it } from 'vitest';
import { HttpClient } from './api.ts';
import { sameSession } from './rollforward.ts';

describe('sameSession', () => {
  it('copies every cookie to a client of another base URL', () => {
    const original = new HttpClient('http://localhost:33000');
    original.jar.store(['plimail_sid=abc; Path=/; HttpOnly', 'mf_td=def; Path=/']);
    const copy = sameSession(original, 'http://localhost:33100');
    expect(copy.jar.header()).toBe('plimail_sid=abc; mf_td=def');
  });

  it('gives an empty client when there is no cookie', () => {
    expect(sameSession(new HttpClient('http://a'), 'http://b').jar.header()).toBeUndefined();
  });
});
