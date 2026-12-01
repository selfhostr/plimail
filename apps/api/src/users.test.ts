import { expect, it } from 'vitest';
import { lastSeenThrottle } from './users.ts';

it('writes last_seen_at at most once every 5 minutes per user, and retries after a failure', async () => {
  let t = 0;
  const writes: string[] = [];
  let fail = false;
  const touch = lastSeenThrottle(
    async (u) => {
      writes.push(u);
      if (fail) throw new Error('db');
    },
    () => t,
  );
  touch('a');
  touch('a');
  touch('b');
  t = 5 * 60 * 1000 - 1;
  touch('a');
  t = 5 * 60 * 1000;
  fail = true;
  touch('a');
  await new Promise((r) => setTimeout(r, 0));
  touch('a');
  expect(writes).toEqual(['a', 'b', 'a', 'a']);
});
