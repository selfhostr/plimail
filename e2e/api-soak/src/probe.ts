// What the soak reads from the API process from outside: RSS and sockets from /proc, the heap after a
// forced GC and the event loop delay through the inspector (the API is started with --inspect on loopback).
import { readdirSync, readFileSync, readlinkSync } from 'node:fs';
import { createServer, type Server } from 'node:net';

/**
 * `n` distinct TCP ports free on loopback right now: all held open together, then released. Each soak
 * gets its own ports by default, so two soaks (or a soak and another agent's API) never collide.
 */
export async function freePorts(n: number): Promise<number[]> {
  const servers: Server[] = [];
  try {
    for (let i = 0; i < n; i++) {
      const server = createServer();
      servers.push(server);
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => resolve());
      });
    }
    return servers.map((s) => {
      const a = s.address();
      if (!a || typeof a === 'string') throw new Error('no port');
      return a.port;
    });
  } finally {
    await Promise.all(servers.map((s) => new Promise((r) => s.close(() => r(undefined)))));
  }
}

/** Resident set size in bytes, or null when the process is gone. */
export function rssBytes(pid: number): number | null {
  try {
    const m = /^VmRSS:\s+(\d+) kB/m.exec(readFileSync(`/proc/${pid}/status`, 'utf8'));
    return m?.[1] ? Number(m[1]) * 1024 : null;
  } catch {
    return null;
  }
}

/** Open TCP sockets of the process, and how many of them go to each of the given remote ports. */
export function socketsByRemotePort(
  pid: number,
  ports: readonly number[],
): { total: number; byPort: Map<number, number> } | null {
  try {
    const inodes = new Set<string>();
    for (const fd of readdirSync(`/proc/${pid}/fd`)) {
      try {
        const m = /^socket:\[(\d+)\]$/.exec(readlinkSync(`/proc/${pid}/fd/${fd}`));
        if (m?.[1]) inodes.add(m[1]);
      } catch {
        // closed while listing
      }
    }
    const wanted = new Set(ports);
    const byPort = new Map<number, number>(ports.map((p) => [p, 0]));
    let total = 0;
    for (const file of [`/proc/${pid}/net/tcp`, `/proc/${pid}/net/tcp6`]) {
      let text = '';
      try {
        text = readFileSync(file, 'utf8');
      } catch {
        continue;
      }
      for (const line of text.split('\n').slice(1)) {
        const cols = line.trim().split(/\s+/);
        const remote = cols[2];
        const state = cols[3];
        const inode = cols[9];
        if (!remote || !inode || !inodes.has(inode)) continue;
        total++;
        if (state !== '01') continue; // ESTABLISHED only
        const port = Number.parseInt(remote.split(':')[1] ?? '', 16);
        if (wanted.has(port)) byPort.set(port, (byPort.get(port) ?? 0) + 1);
      }
    }
    return { total, byPort };
  } catch {
    return null;
  }
}

/** Event loop delay of the API over the last window, in ms, the timer resolution already taken off. */
export type LoopDelay = { p50: number; p99: number; max: number };

/** Resolution of the delay histogram in the API (ms); a reading of `r` means a lag of `r - LOOP_RESOLUTION_MS`. */
export const LOOP_RESOLUTION_MS = 10;

/** Histogram values (ns) to a lag in ms. */
export function lagMs(ns: number): number {
  return Math.max(0, Math.round((ns / 1e6 - LOOP_RESOLUTION_MS) * 10) / 10);
}

export type HeapSample = {
  /** V8 heap in use right after a full GC. */
  heapUsed: number;
  heapTotal: number;
  external: number;
  arrayBuffers: number;
};

/** A minimal Chrome DevTools Protocol client on the inspector of the API process. */
export class Inspector {
  #socket: WebSocket | null = null;
  #next = 1;
  readonly #pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();

  async connect(port: number, timeoutMs = 30_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    let url: string | undefined;
    while (!url) {
      try {
        const list = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as {
          webSocketDebuggerUrl?: string;
        }[];
        url = list[0]?.webSocketDebuggerUrl;
      } catch {
        // not listening yet
      }
      if (!url) {
        if (Date.now() > deadline) throw new Error(`inspector on port ${port} did not answer`);
        await new Promise((r) => setTimeout(r, 300));
      }
    }
    const socket = new WebSocket(url);
    await new Promise<void>((resolve, reject) => {
      socket.addEventListener('open', () => resolve(), { once: true });
      socket.addEventListener('error', () => reject(new Error('inspector socket error')), { once: true });
    });
    socket.addEventListener('message', (event) => {
      const msg = JSON.parse(String(event.data)) as { id?: number; result?: unknown; error?: unknown };
      if (msg.id === undefined) return;
      const p = this.#pending.get(msg.id);
      if (!p) return;
      this.#pending.delete(msg.id);
      if (msg.error) p.reject(new Error(JSON.stringify(msg.error)));
      else p.resolve(msg.result);
    });
    socket.addEventListener('close', () => {
      for (const p of this.#pending.values()) p.reject(new Error('inspector closed'));
      this.#pending.clear();
      this.#socket = null;
    });
    this.#socket = socket;
  }

  call(method: string, params: Record<string, unknown> = {}, timeoutMs = 60_000): Promise<unknown> {
    const socket = this.#socket;
    if (!socket) return Promise.reject(new Error('inspector not connected'));
    const id = this.#next++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new Error(`${method} timed out`));
      }, timeoutMs);
      this.#pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      socket.send(JSON.stringify({ id, method, params }));
    });
  }

  /** Full GC, then `process.memoryUsage()` of the API. */
  async heapAfterGc(): Promise<HeapSample> {
    await this.call('HeapProfiler.collectGarbage');
    const r = (await this.call('Runtime.evaluate', {
      expression: 'JSON.stringify(process.memoryUsage())',
      returnByValue: true,
    })) as { result?: { value?: string } };
    const m = JSON.parse(r.result?.value ?? '{}') as Partial<HeapSample>;
    return {
      heapUsed: m.heapUsed ?? 0,
      heapTotal: m.heapTotal ?? 0,
      external: m.external ?? 0,
      arrayBuffers: m.arrayBuffers ?? 0,
    };
  }

  /** Starts an event loop delay histogram inside the API process. */
  async startLoopDelay(): Promise<void> {
    await this.#evaluate(
      `globalThis.__soakLoopDelay ??= process.getBuiltinModule('node:perf_hooks').monitorEventLoopDelay({ resolution: ${LOOP_RESOLUTION_MS} }); globalThis.__soakLoopDelay.enable(); 'ok'`,
    );
  }

  /** The delay since the last call (or the start), then a fresh window. */
  async loopDelay(): Promise<LoopDelay> {
    const raw = await this.#evaluate(
      "(() => { const h = globalThis.__soakLoopDelay; if (!h) return '{}'; const v = { p50: h.percentile(50), p99: h.percentile(99), max: h.max }; h.reset(); return JSON.stringify(v); })()",
    );
    const v = JSON.parse(raw) as Partial<Record<keyof LoopDelay, number>>;
    return { p50: lagMs(v.p50 ?? 0), p99: lagMs(v.p99 ?? 0), max: lagMs(v.max ?? 0) };
  }

  async #evaluate(expression: string): Promise<string> {
    const r = (await this.call('Runtime.evaluate', { expression, returnByValue: true })) as {
      result?: { value?: unknown };
      exceptionDetails?: { text?: string };
    };
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text ?? 'evaluate failed');
    return String(r.result?.value ?? '');
  }

  close(): void {
    this.#socket?.close();
  }
}
