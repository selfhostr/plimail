// Starts the `/ws` connection once signed in. Each event goes through `applyEvent` into the query cache and
// into the sync state, in batches (eventBatch.ts); every reconnect invalidates the whole cache, since missed
// events are not replayed.
import { createWsManager, type WsManager } from '@plimail/client';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { closeForEvent } from '../pwa/closeRead.ts';
import { createEventBatcher } from './eventBatch.ts';
import { syncStoreFor } from './sync.ts';

export function wsUrl(location: Pick<Location, 'protocol' | 'host'>): string {
  return `${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}/ws`;
}

export function useLiveUpdates(enabled: boolean) {
  const queryClient = useQueryClient();
  useEffect(() => {
    if (!enabled) return;
    const sync = syncStoreFor(queryClient);
    const batcher = createEventBatcher(queryClient, (event) => sync.dispatch(event));
    const manager: WsManager = createWsManager({
      url: wsUrl(window.location),
      onEvent: (event) => {
        closeForEvent(event);
        batcher.push(event);
      },
      invalidateAll: () => {
        batcher.flush();
        void queryClient.invalidateQueries();
      },
      onStatus: (status) => sync.setStatus(status),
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
      batcher.stop();
    };
  }, [enabled, queryClient]);
}
