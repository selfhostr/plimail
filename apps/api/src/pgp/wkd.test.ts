import { expect, it } from 'vitest';
import { createWkd } from './wkd.ts';

it('remembers an answer for the user who asked, never for another one', async () => {
  let fetches = 0;
  const lookup = createWkd(async () => {
    fetches++;
    return new Response(null, { status: 404 });
  });
  await lookup('bob', 'lawyer@firm.example');
  const once = fetches;
  await lookup('bob', 'Lawyer@firm.example');
  expect(fetches).toBe(once);
  // As long as for an address nobody asked about: the delay tells nothing about bob.
  await lookup('ann', 'lawyer@firm.example');
  expect(fetches).toBe(2 * once);
});
