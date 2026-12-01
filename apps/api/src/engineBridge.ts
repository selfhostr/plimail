// Engine events carry an account, the bus wants a user: this joins the two.
import type { EngineEvent, MailEngine } from '@plimail/contract';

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
  const types: EngineEvent['type'][] = [
    'sync_complete',
    'flags_synced',
    'folders_synced',
    'new_messages',
    'folder_counts',
    'account_error',
  ];
  const offs = types.map((t) =>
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
