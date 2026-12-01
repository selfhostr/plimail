import { describe, expect, it } from 'vitest';
import { invitationUid, SEED_KEYS, seedMessageId, seedMessages } from './seed.ts';

describe('seedMessages', () => {
  it('gives one CRLF message per key, each with its own Message-ID', () => {
    const messages = seedMessages('r1', 'u1@lab.test');
    expect(messages).toHaveLength(SEED_KEYS.length);
    SEED_KEYS.forEach((key, i) => {
      expect(messages[i]).toContain(`Message-ID: ${seedMessageId('r1', key)}`);
    });
    expect(messages.every((m) => !/[^\r]\n/.test(m))).toBe(true);
    expect(messages[3]).toContain(`In-Reply-To: ${seedMessageId('r1', 'plain')}`);
    expect(messages[5]).toContain(`UID:${invitationUid('r1')}`);
    expect(messages[5]).toMatch(/DTSTART:\d{8}T\d{6}Z/);
  });
});
