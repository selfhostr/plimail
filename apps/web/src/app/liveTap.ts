// The socket of live.ts for a screen loaded later (the chat's typing signal): it takes the events once it is there, and
// sends its own frames. Nothing else, as this is in the first load.
import type { WsClientMessage, WsServerEvent } from '@plimail/contract';

export const liveTap: {
  /** Every event, as it comes; null when the socket is closed for good (another user, a sign-out). */
  onEvent?: (event: WsServerEvent | null) => void;
  send?: ((message: WsClientMessage) => boolean) | undefined;
} = {};
