// Starts the `/ws` connection once signed in. Every reconnect invalidates the whole query cache; applying
// each event to the cache (`applyEvent`) comes with the screens that show the data.
import { createWsManager, type WsManager } from '@plimail/client';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';

export function wsUrl(location: Pick<Location, 'protocol' | 'host'>): string {
  return `${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}/ws`;
}

export function useLiveUpdates(enabled: boolean) {
  const queryClient = useQueryClient();
  useEffect(() => {
    if (!enabled) return;
    const manager: WsManager = createWsManager({
      url: wsUrl(window.location),
      onEvent: () => {},
      invalidateAll: () => void queryClient.invalidateQueries(),
      onInvalidFrame: (raw, reason) => console.warn(`ws: ignored frame (${reason})`, raw),
    });
    const revive = () => {
      if (document.visibilityState === 'visible') manager.revive();
    };
    manager.start();
    document.addEventListener('visibilitychange', revive);
    window.addEventListener('online', revive);
    return () => {
      document.removeEventListener('visibilitychange', revive);
      window.removeEventListener('online', revive);
      manager.stop();
    };
  }, [enabled, queryClient]);
}
