import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render } from '@testing-library/react';
import { expect, it } from 'vitest';
import { type ChatMember, membersKey, useMember } from './api.ts';

const member = (id: string, status: 'online' | 'away') =>
  ({ id, username: id, displayName: id, status, online: status === 'online' }) as unknown as ChatMember;

const drawn: (string | undefined)[] = [];
function Person() {
  drawn.push(useMember('ann')?.status);
  return null;
}

it('draws again only for the person it shows', async () => {
  const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Number.POSITIVE_INFINITY } } });
  qc.setQueryData(membersKey, { members: [member('ann', 'online'), member('ben', 'online')] });
  render(
    <QueryClientProvider client={qc}>
      <Person />
    </QueryClientProvider>,
  );
  const first = drawn.length;
  const set = (id: string) =>
    act(async () => {
      qc.setQueryData(membersKey, (d: { members: ChatMember[] } | undefined) => ({
        members: (d?.members ?? []).map((m) => (m.id === id ? member(id, 'away') : m)),
      }));
      await new Promise((done) => setTimeout(done, 0));
    });
  await set('ben');
  expect(drawn).toHaveLength(first);
  await set('ann');
  expect(drawn.at(-1)).toBe('away');
});
