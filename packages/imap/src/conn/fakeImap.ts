// A stand-in for ImapFlow in unit tests: only what the connection layer touches.
import { EventEmitter } from 'node:events';
import type { ImapFlow, ImapFlowOptions } from 'imapflow';

export type ConnectBehaviour = 'ok' | 'hang' | Error;

/** What STATUS INBOX answers, shared by every client of one factory (they all see one server). */
export type FakeInbox = { messages: number; uidNext: number; fail?: Error; hang?: boolean };

export class FakeImap extends EventEmitter {
  readonly options: ImapFlowOptions;
  usable = false;
  idling = false;
  mailbox: false | { path: string; exists?: number; readOnly?: true } = false;
  /** Every mailboxOpen, in order: EXAMINE when `readOnly`. */
  opens: Array<{ path: string; readOnly: boolean }> = [];
  statusCalls = 0;
  capabilities = new Map<string, boolean | number>([['IDLE', true]]);
  closed = false;
  closeCalls = 0;
  logoutCalls = 0;
  noopCalls = 0;
  sent = 0;
  received = 0;
  /** What the next noop() does. */
  noopBehaviour: 'ok' | 'hang' | Error = 'ok';
  /** Listeners registered before connect() ran. */
  listenersAtConnect: string[] = [];
  private readonly connectBehaviour: ConnectBehaviour;
  private readonly pending = new Set<(err: Error) => void>();
  private readonly inbox: FakeInbox;

  constructor(
    options: ImapFlowOptions,
    connect: ConnectBehaviour,
    inbox: FakeInbox = { messages: 0, uidNext: 1 },
  ) {
    super();
    this.options = options;
    this.connectBehaviour = connect;
    this.inbox = inbox;
  }

  connect(): Promise<void> {
    this.listenersAtConnect = this.eventNames().map(String);
    const b = this.connectBehaviour;
    if (b instanceof Error) return Promise.reject(b);
    if (b === 'hang') return this.hang();
    this.usable = true;
    return Promise.resolve();
  }

  async mailboxOpen(path: string, options?: { readOnly?: boolean }): Promise<{ path: string }> {
    const readOnly = options?.readOnly === true;
    this.opens.push({ path, readOnly });
    this.mailbox = readOnly ? { path, readOnly } : { path };
    // auto-IDLE arms once the connection is quiet; the fake arms it at once
    if (this.options.disableAutoIdle === false) this.idling = true;
    return this.mailbox;
  }

  async status(path: string): Promise<{ path: string; messages: number; uidNext: number }> {
    this.statusCalls++;
    if (this.inbox.fail) throw this.inbox.fail;
    if (this.inbox.hang) return this.hang();
    return { path, messages: this.inbox.messages, uidNext: this.inbox.uidNext };
  }

  /** The server announces new mail on this session (an untagged EXISTS), as imapflow reports it. */
  announce(count: number): void {
    if (!this.mailbox) return;
    const prevCount = this.mailbox.exists ?? 0;
    this.mailbox.exists = count;
    this.emit('exists', { path: this.mailbox.path, count, prevCount });
  }

  noop(): Promise<void> {
    this.noopCalls++;
    const b = this.noopBehaviour;
    if (b instanceof Error) return Promise.reject(b);
    if (b === 'hang') return this.hang();
    this.received += 10;
    return Promise.resolve();
  }

  logout(): Promise<void> {
    this.logoutCalls++;
    return this.hang();
  }

  /** A command the server never answers; close() rejects it, as imapflow does. */
  hang<T>(): Promise<T> {
    return new Promise<T>((_, reject) => {
      if (this.closed) reject(new Error('Connection not available'));
      else this.pending.add(reject);
    });
  }

  close(): void {
    this.closeCalls++;
    if (this.closed) return;
    this.closed = true;
    this.usable = false;
    this.idling = false;
    this.mailbox = false;
    for (const r of this.pending) r(new Error('Connection not available'));
    this.pending.clear();
    this.emit('close');
  }

  stats(): { sent: number; received: number } {
    return { sent: this.sent, received: this.received };
  }

  /** The server or the network ended the session. */
  drop(): void {
    this.close();
  }
}

/** A client factory whose connects follow `plan` in order, then `fallback`. */
export function fakeFactory(plan: ConnectBehaviour[] = [], fallback: ConnectBehaviour = 'ok') {
  const created: FakeImap[] = [];
  const inbox: FakeInbox = { messages: 0, uidNext: 1 };
  const factory = (options: ImapFlowOptions): ImapFlow => {
    const c = new FakeImap(options, plan.length > 0 ? (plan.shift() as ConnectBehaviour) : fallback, inbox);
    created.push(c);
    return c as unknown as ImapFlow;
  };
  return { factory, created, plan, inbox };
}

export const asFake = (c: ImapFlow): FakeImap => c as unknown as FakeImap;

/** Server text the way imapflow reports a refused command. */
export function serverError(text: string, code?: string): Error {
  return Object.assign(new Error('Command failed'), {
    responseText: text,
    ...(code ? { serverResponseCode: code } : {}),
  });
}
