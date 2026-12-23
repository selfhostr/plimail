import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { useEffect } from 'react';
import { useUnreadBadge } from './badge.ts';

/** A path the worker asks the page to open (a notification was clicked), or null for anything else. */
export function openPathOf(data: unknown): string | null {
  if (data === null || typeof data !== 'object') return null;
  const { type, path } = data as { type?: unknown; path?: unknown };
  return type === 'OPEN' && typeof path === 'string' && path.startsWith('/') && !path.startsWith('//')
    ? path
    : null;
}

/** What the installed app adds to the shell: the unread badge, and notification clicks that open a message. */
export function usePwa(): void {
  useUnreadBadge();
  const router = useRouter();
  const queryClient = useQueryClient();
  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    const onMessage = (e: MessageEvent) => {
      const path = openPathOf(e.data);
      if (path) router.history.push(path);
      if (e.data?.type === 'SOUND')
        void import('../sounds/alerts.ts').then((m) => m.answerSound(queryClient, e));
    };
    navigator.serviceWorker.addEventListener('message', onMessage);
    return () => navigator.serviceWorker.removeEventListener('message', onMessage);
  }, [router, queryClient]);
}
