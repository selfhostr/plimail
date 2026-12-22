import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { renderUrl } from '../screens/mail/BodyFrame.tsx';
import { keys } from '../screens/mail/cache.ts';
import { printMail } from '../screens/mail/print/printMail.ts';
import { bodyQuery } from '../screens/mail/queries.ts';
import { bodyFullKey, bodyKey, INLINE_IMAGES } from './bodyRequest.ts';

const id = '3f2c1d4e-0000-4000-8000-000000000001';

describe('how a body is asked for', () => {
  it('the reading frame and its page ask for the pictures as URLs', () => {
    const url = new URL(renderUrl(id, 'dark'), 'https://m.test');
    expect(url.searchParams.get('inlineImages')).toBe('url');
    expect(url.searchParams.get('theme')).toBe('dark');
    expect(new URL(renderUrl(id, 'light', true), 'https://m.test').searchParams.get('remoteImages')).toBe(
      '1',
    );
  });

  it('the page of a print keeps its pictures inside it', async () => {
    const asked: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        asked.push(url);
        return new Response('no', { status: 500 });
      }),
    );
    await expect(printMail(id, {} as never, {} as never)).rejects.toThrow();
    vi.unstubAllGlobals();
    expect(asked).toHaveLength(1);
    expect(asked[0]).not.toContain('inlineImages');
  });

  it('the body query, the cache keys and the offline copy are one key: a mail is fetched once', () => {
    expect(bodyQuery(id).queryKey).toEqual(bodyKey(id));
    expect(keys.body(id)).toEqual(bodyKey(id));
    expect(INLINE_IMAGES).toEqual({ inlineImages: 'url' });
  });

  it('the body with its pictures inside has a key of its own, which no cache shares or keeps', () => {
    expect(bodyFullKey(id)).not.toEqual(bodyKey(id));
    const qc = new QueryClient();
    qc.setQueryData(bodyKey(id), { html: '/api/mail/inline/x' });
    expect(qc.getQueryData(bodyFullKey(id))).toBeUndefined();
  });
});
