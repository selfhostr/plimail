// What the soak reads from the API process from outside: RSS and sockets from /proc, the heap after a
// forced GC through the inspector (the API is started with --inspect on loopback).
import { readdirSync, readFileSync, readlinkSync } from 'node:fs';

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

  close(): void {
    this.#socket?.close();
  }
}
