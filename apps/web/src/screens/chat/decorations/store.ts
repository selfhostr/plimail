// Who wears which decoration, for every avatar of the app, kept outside React Query so that an avatar in a long list
// costs one map lookup and no query observer. `DecorationDirectory.tsx` (a lazy chunk, mounted by the rail for a user
// in an organisation) fills it from `chat.decorationDirectory` and again on each `profile` event.
import type { ChatDecorationId } from '@plimail/contract';
import { useSyncExternalStore } from 'react';
import { useDecorationsFeature } from '../me.ts';

type State = {
  version: string | null;
  byUser: ReadonlyMap<string, ChatDecorationId>;
  byAddress: ReadonlyMap<string, ChatDecorationId>;
};

let state: State = { version: null, byUser: new Map(), byAddress: new Map() };
const listeners = new Set<() => void>();

/** The comparable form of an address: trimmed, lower case (the server stores its normalized form). */
export const addressKey = (address: string): string => address.trim().toLowerCase();

export function setDirectory(
  version: string | null,
  entries: readonly { userId: string; address: string | null; decoration: ChatDecorationId }[],
): void {
  state = {
    version,
    byUser: new Map(entries.map((e) => [e.userId, e.decoration])),
    byAddress: new Map(
      entries.filter((e) => e.address).map((e) => [addressKey(e.address as string), e.decoration]),
    ),
  };
  for (const l of listeners) l();
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

/** The version of the images (their URLs carry it); null while the directory is not loaded or the server has none. */
export const useDecorationVersion = (): string | null => useSyncExternalStore(subscribe, () => state.version);

/** The decoration of a member (by id) or of the person behind a mail address, null for none. */
export function useDecorationOf(who: {
  userId?: string | null;
  address?: string | null;
}): ChatDecorationId | null {
  return useSyncExternalStore(subscribe, () => {
    if (state.version === null) return null;
    if (who.userId) return state.byUser.get(who.userId) ?? null;
    if (who.address) return state.byAddress.get(addressKey(who.address)) ?? null;
    return null;
  });
}

/** The URL of an image. The hole for the photo has a radius of 480 / 4.9 pixels: the image is 2.29 times the avatar. */
export function decorationUrl(id: ChatDecorationId, big: boolean, version: string): string {
  return `/api/chat/decorations/images/${id}${big ? '' : '-small'}.webp?v=${encodeURIComponent(version)}`;
}

/** Tests: forget the directory. */
export function resetDirectory(): void {
  setDirectory(null, []);
}
