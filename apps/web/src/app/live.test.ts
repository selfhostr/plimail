import { describe, expect, it } from 'vitest';
import { wsUrl } from './live.ts';

describe('wsUrl', () => {
  it('follows the page scheme and host', () => {
    expect(wsUrl({ protocol: 'https:', host: 'mail.example' })).toBe('wss://mail.example/ws');
    expect(wsUrl({ protocol: 'http:', host: 'localhost:5173' })).toBe('ws://localhost:5173/ws');
  });
});
