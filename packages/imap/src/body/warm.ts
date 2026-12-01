import type { Logger } from '@plimail/core';
import type { ProviderProfile } from '../conn/profiles.ts';
import type { BodyRef, BodyService } from './service.ts';

/** A sync that brought more new messages than this is a bulk import, not new mail worth warming. */
export const WARM_MAX_NEW_MESSAGES = 5;

export interface WarmDeps {
  bodies: Pick<BodyService, 'fetchBody'>;
  log: Pick<Logger, 'warn'>;
  profile: Pick<ProviderProfile, 'prefetchNewBodies' | 'prefetchNewBodiesLimit'>;
}

/**
 * Post-sync warm (SPEC rule 58): stores the body of the newest messages a sync just found, so opening one
 * right after it arrives needs no IMAP round trip. Never throws: a failure only means the first open is slower.
 * `messages` are oldest first, as the sync produced them; the newest ones are warmed. Already stored bodies
 * are left alone by `fetchBody` itself.
 */
export async function warmNewBodies(deps: WarmDeps, messages: BodyRef[]): Promise<{ warmed: number }> {
  const { profile } = deps;
  if (
    messages.length === 0 ||
    messages.length > WARM_MAX_NEW_MESSAGES ||
    profile.prefetchNewBodies === false
  ) {
    return { warmed: 0 };
  }
  const limit = Math.max(1, Number(profile.prefetchNewBodiesLimit) || messages.length);
  let warmed = 0;
  for (const ref of messages.slice(-limit)) {
    try {
      await deps.bodies.fetchBody(ref, { background: true });
      warmed++;
    } catch (err) {
      deps.log.warn({ accountId: ref.accountId, uid: ref.uid, err }, 'body warm failed');
    }
  }
  return { warmed };
}
