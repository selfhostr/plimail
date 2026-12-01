import {
  ENGINE_EVENT_TYPES,
  type EngineEvent,
  type EngineEventOf,
  type EngineEventType,
  type WsNewMessagePreview,
} from '@plimail/contract';
import type { NewMessagePayload, WsEvent } from '../events/index.ts';

const ENGINE_TYPES: ReadonlySet<string> = new Set(ENGINE_EVENT_TYPES);

function preview(m: NewMessagePayload): WsNewMessagePreview {
  return {
    id: m.id,
    accountId: m.accountId,
    folder: m.folder,
    subject: m.subject ?? null,
    fromName: m.fromName ?? null,
    fromEmail: m.fromEmail ?? null,
  };
}

/**
 * An event of the sync, status or connection layers in the contract's wire shape, or null when it is not
 * one the engine emits (the API's own events, or `sync_complete` without an account).
 */
export function toEngineEvent(e: WsEvent): EngineEvent | null {
  switch (e.type) {
    case 'new_messages':
      return { ...e, messages: e.messages.map(preview), alertMessages: e.alertMessages.map(preview) };
    case 'sync_complete':
      return e.accountId === null ? null : { type: 'sync_complete', accountId: e.accountId };
    case 'exists_hint':
      return e.delta > 0 ? e : null;
    default:
      return ENGINE_TYPES.has(e.type) ? (e as EngineEvent) : null;
  }
}

type Listener = (e: EngineEvent) => void;

/** Listeners per event type. A throwing listener is reported and never stops the others. */
export class EngineEmitter {
  private readonly listeners = new Map<EngineEventType, Set<Listener>>();
  private readonly onListenerError: (err: unknown, event: EngineEvent) => void;

  constructor(onListenerError: (err: unknown, event: EngineEvent) => void) {
    this.onListenerError = onListenerError;
  }

  on<T extends EngineEventType>(type: T, fn: (event: EngineEventOf<T>) => void): () => void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    // emit() hands a listener only the events of the type it subscribed to.
    const listener = fn as Listener;
    set.add(listener);
    return () => set.delete(listener);
  }

  emit(event: EngineEvent): void {
    for (const fn of this.listeners.get(event.type) ?? []) {
      try {
        fn(event);
      } catch (err) {
        this.onListenerError(err, event);
      }
    }
  }
}
