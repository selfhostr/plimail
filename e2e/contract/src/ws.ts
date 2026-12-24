import type { WsClientMessage } from '@plimail/contract';
import type { z } from 'zod';
import { formatIssues } from './validate.ts';

type Schema = Pick<z.ZodType, 'safeParse'>;

export type WsValidator = {
  /** The contract export it was built from. */
  source: string;
  validate(event: unknown): string[];
};

function isSchema(value: unknown): value is Schema {
  return !!value && typeof (value as Schema).safeParse === 'function';
}

const UNION_NAMES = ['WsServerEvent', 'WsEvent', 'ServerEvent'];
const MAP_NAMES = ['wsServerEvents', 'wsEvents', 'serverEvents'];

/**
 * Finds the WebSocket event schema in the contract: either one schema of every server event
 * (`WsServerEvent`, `WsEvent`), or a record of one schema per `type` (`wsServerEvents`, `wsEvents`).
 */
export function findWsValidator(contract: Record<string, unknown>): WsValidator | null {
  for (const name of UNION_NAMES) {
    const schema = contract[name];
    if (!isSchema(schema)) continue;
    return {
      source: name,
      validate(event) {
        const parsed = schema.safeParse(event);
        return parsed.success ? [] : formatIssues(parsed.error, 'event');
      },
    };
  }
  for (const name of MAP_NAMES) {
    const record = contract[name];
    if (!record || typeof record !== 'object' || isSchema(record)) continue;
    const byType = record as Record<string, unknown>;
    if (!Object.values(byType).every(isSchema)) continue;
    return {
      source: name,
      validate(event) {
        const type = (event as { type?: unknown } | null)?.type;
        if (typeof type !== 'string') return ['event has no string `type`'];
        const schema = byType[type];
        if (!isSchema(schema)) return [`event type "${type}" is not in the contract`];
        const parsed = schema.safeParse(event);
        return parsed.success ? [] : formatIssues(parsed.error, `event ${type}`);
      },
    };
  }
  return null;
}

export type CapturedFrame = { at: number; raw: string };

/** Listens on the backend's /ws with the session cookie and keeps every frame it receives. */
export class WsCapture {
  readonly frames: CapturedFrame[] = [];
  readonly errors: string[] = [];
  #socket: WebSocket | null = null;

  async open(baseUrl: string, cookie: string | undefined, timeoutMs = 10_000): Promise<void> {
    const url = `${baseUrl.replace(/^http/, 'ws')}/ws`;
    // Node's WebSocket (undici) takes extra handshake headers; a browser sends the cookie itself.
    const Ctor = WebSocket as unknown as new (
      url: string,
      init: { headers: Record<string, string> },
    ) => WebSocket;
    const socket = new Ctor(url, { headers: cookie ? { cookie } : {} });
    this.#socket = socket;
    socket.addEventListener('message', (event) => {
      const data = event.data;
      this.frames.push({ at: Date.now(), raw: typeof data === 'string' ? data : String(data) });
    });
    socket.addEventListener('error', () => this.errors.push('socket error'));
    socket.addEventListener('close', (event) => {
      if (event.code !== 1000 && event.code !== 1005)
        this.errors.push(`closed with ${event.code} ${event.reason}`);
    });
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`no WebSocket open on ${url} after ${timeoutMs} ms`)),
        timeoutMs,
      );
      socket.addEventListener('open', () => {
        clearTimeout(timer);
        resolve();
      });
      socket.addEventListener('close', (event) => {
        clearTimeout(timer);
        reject(new Error(`WebSocket ${url} closed during the handshake (${event.code})`));
      });
    });
  }

  /**
   * Waits until a frame of `type` has arrived. The hub reads the client's frames only once it has looked the
   * session up and sent `connected`: a ping sent before that is dropped, and no `pong` ever comes.
   */
  async waitFor(type: string, timeoutMs = 10_000): Promise<void> {
    const seen = () =>
      this.frames.some((f) => {
        try {
          return (JSON.parse(f.raw) as { type?: unknown } | null)?.type === type;
        } catch {
          return false;
        }
      });
    const end = Date.now() + timeoutMs;
    while (!seen()) {
      if (Date.now() > end) throw new Error(`no "${type}" frame on the WebSocket after ${timeoutMs} ms`);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }

  /** Sends a frame of the client: a ping (the hub answers `pong` on this socket only), what the page shows, typing. */
  send(message: WsClientMessage): void {
    this.#socket?.send(JSON.stringify(message));
  }

  close(): void {
    this.#socket?.close(1000);
    this.#socket = null;
  }
}

export type WsReport = { total: number; byType: Record<string, number>; problems: string[] };

/** Validates every captured frame; a frame that is not JSON is a problem too. */
export function validateFrames(frames: readonly CapturedFrame[], validator: WsValidator): WsReport {
  const byType: Record<string, number> = {};
  const problems: string[] = [];
  for (const frame of frames) {
    let event: unknown;
    try {
      event = JSON.parse(frame.raw);
    } catch {
      problems.push(`not JSON: ${frame.raw.slice(0, 200)}`);
      continue;
    }
    const type = String((event as { type?: unknown } | null)?.type ?? '(none)');
    byType[type] = (byType[type] ?? 0) + 1;
    for (const problem of validator.validate(event)) {
      problems.push(`${type}: ${problem} in ${frame.raw.slice(0, 200)}`);
    }
  }
  return { total: frames.length, byType, problems };
}
