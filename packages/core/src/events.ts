import type { EngineEvent } from '@plimail/contract';

export type EventListener = (userId: string, event: EngineEvent) => void;

/** In-process bus. Events are published for one user; a listener may subscribe to one user or to all. */
export class EventBus {
  private readonly all = new Set<EventListener>();
  private readonly perUser = new Map<string, Set<EventListener>>();

  private readonly onListenerError: (err: unknown, userId: string, event: EngineEvent) => void;

  constructor(onListenerError: (err: unknown, userId: string, event: EngineEvent) => void = () => {}) {
    this.onListenerError = onListenerError;
  }

  /** Returns an unsubscribe function. */
  subscribe(listener: EventListener, userId?: string): () => void {
    let set = userId === undefined ? this.all : this.perUser.get(userId);
    if (!set) {
      set = new Set();
      this.perUser.set(userId as string, set);
    }
    set.add(listener);
    return () => {
      set.delete(listener);
      if (userId !== undefined && set.size === 0) this.perUser.delete(userId);
    };
  }

  /** A throwing listener is reported to onListenerError and never stops the others. */
  publish(userId: string, event: EngineEvent): void {
    const targets = [...(this.perUser.get(userId) ?? []), ...this.all];
    for (const fn of targets) {
      try {
        fn(userId, event);
      } catch (err) {
        try {
          this.onListenerError(err, userId, event);
        } catch {
          // the error reporter itself must not break delivery
        }
      }
    }
  }
}
