import { describe, expect, it } from 'vitest';
import { replyChain } from './snooze.ts';

const n = (
  message_id: string,
  in_reply_to: string | null = null,
  thread_references: string | null = null,
) => ({
  message_id,
  in_reply_to,
  thread_references,
});

describe('replyChain', () => {
  it('follows In-Reply-To and References both ways, and leaves subject-only siblings out', () => {
    const pool = [
      n('<a@x>'),
      n('<sent@x>', '<a@x>'),
      n('<b@x>', '<sent@x>', '<a@x> <sent@x>'),
      n('<notification@x>'),
      n('<other@x>', '<unknown@x>'),
    ];
    expect([...replyChain(pool, '<b@x>')].sort()).toEqual(['<a@x>', '<b@x>', '<sent@x>']);
    expect([...replyChain(pool, '<notification@x>')]).toEqual(['<notification@x>']);
  });

  it('answers the start alone when it is not in the pool', () => {
    expect([...replyChain([], '<a@x>')]).toEqual(['<a@x>']);
  });
});
