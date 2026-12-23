// What is kept of a conversation goes when the server says it is not the user's any more (createQueryClient).
import { ApiError } from '@plimail/client';
import { describe, expect, it } from 'vitest';
import { createQueryClient } from './api.ts';

describe('a query of the chat that answers « not found »', () => {
  it('keeps nothing of what it had; another failure, or another part of the app, does', async () => {
    const qc = createQueryClient();
    const ask = async (key: string, status: number) => {
      qc.setQueryData([key], { words: 'of the team' });
      await qc
        .fetchQuery({
          queryKey: [key],
          queryFn: () => Promise.reject(new ApiError(key, status, { error: 'No' })),
          retry: false,
          staleTime: 0,
        })
        .catch(() => {});
      return qc.getQueryData([key]);
    };
    expect(await ask('chat.messages', 404)).toBeUndefined();
    expect(await ask('chat.messages', 500)).toEqual({ words: 'of the team' });
    expect(await ask('mail.getMessage', 404)).toEqual({ words: 'of the team' });
  });
});
