// Engine events carry an account, the bus wants a user: this joins the two.
import { ENGINE_EVENT_TYPES, type EngineEvent, type MailEngine } from '@plimail/contract';

/**
 * Publishes engine events on the bus for the account's owner. Events of an account with no known
 * owner are dropped (and reported), never sent to someone else.
 */
export function bridgeEngineToBus(
  engine: MailEngine,
  publish: (userId: string, event: EngineEvent) => void,
  ownerOf: (accountId: string) => string | undefined,
  onOrphan: (event: EngineEvent) => void = () => {},
): () => void {
  const offs = ENGINE_EVENT_TYPES.map((t) =>
    engine.on(t, (event) => {
      const owner = ownerOf(event.accountId);
      if (owner) publish(owner, event);
      else onOrphan(event);
    }),
  );
  return () => {
    for (const off of offs) off();
  };
}
