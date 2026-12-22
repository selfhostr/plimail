import { AccessToken, TrackSource } from 'livekit-server-sdk';
import { LK_KEY, LK_SECRET } from './env.ts';

export type TokenOpts = {
  room: string;
  identity: string;
  name?: string;
  /** Default: as the Plimail API grants it (specs/api/chat-rooms.md, Join tokens). */
  grant?: Partial<Parameters<AccessToken['addGrant']>[0]>;
  ttl?: string | number;
  secret?: string;
};

/** A join token shaped like the one of `chat.joinRoom`: microphone, screen and its sound, no camera, no admin. */
export async function joinToken(o: TokenOpts): Promise<string> {
  const t = new AccessToken(LK_KEY, o.secret ?? LK_SECRET, {
    identity: o.identity,
    name: o.name ?? o.identity,
    ttl: o.ttl ?? 60,
  });
  t.addGrant({
    roomJoin: true,
    room: o.room,
    canSubscribe: true,
    canPublish: true,
    canPublishSources: [TrackSource.MICROPHONE, TrackSource.SCREEN_SHARE, TrackSource.SCREEN_SHARE_AUDIO],
    ...o.grant,
  });
  return t.toJwt();
}
