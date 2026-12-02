// Small helpers of the load runner: percentiles, an open-loop HTTP generator, a closed-loop one.
import http from 'node:http';

export const pct = (sorted: number[], p: number): number =>
  sorted.length ? (sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))] as number) : 0;

export type Summary = {
  n: number;
  err: number;
  limited: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
};

export function summarize(latencies: number[], errors = 0, limited = 0): Summary {
  const s = [...latencies].sort((a, b) => a - b);
  const r = (x: number) => Math.round(x * 10) / 10;
  return {
    n: s.length,
    err: errors,
    limited,
    p50: r(pct(s, 50)),
    p95: r(pct(s, 95)),
    p99: r(pct(s, 99)),
    max: r(s.at(-1) ?? 0),
  };
}

export type Req = {
  label: string;
  method?: string;
  path: string;
  headers?: Record<string, string>;
  body?: string;
  /** Statuses that are not errors (default: 200). */
  ok?: number[];
};

export type Sample = { label: string; ms: number; status: number; at: number; ok: boolean };

export class Http {
  readonly agent = new http.Agent({ keepAlive: true, maxSockets: 1024 });
  readonly port: number;
  constructor(port: number) {
    this.port = port;
  }

  one(r: Req): Promise<{ status: number; body: string }> {
    return new Promise((resolve, reject) => {
      const req = http.request(
        {
          host: '127.0.0.1',
          port: this.port,
          agent: this.agent,
          method: r.method ?? 'GET',
          path: r.path,
          headers: { ...(r.body ? { 'content-type': 'application/json' } : {}), ...r.headers },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () =>
            resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString() }),
          );
        },
      );
      req.on('error', reject);
      req.setTimeout(60_000, () => req.destroy(new Error('timeout 60 s')));
      req.end(r.body);
    });
  }

  /** Times one request from `from` (its scheduled start, so queueing in the client counts). */
  async timed(r: Req, from = performance.now()): Promise<Sample> {
    let status = 0;
    try {
      status = (await this.one(r)).status;
    } catch {
      status = 0;
    }
    return {
      label: r.label,
      ms: performance.now() - from,
      status,
      at: from,
      ok: (r.ok ?? [200]).includes(status),
    };
  }

  /**
   * Open loop: `rate` requests per second for `seconds`, started on schedule whatever the server does, with
   * latency counted from the scheduled instant (no coordinated omission). `pick(i)` chooses each request.
   */
  async openLoop(rate: number, seconds: number, pick: (i: number) => Req): Promise<Sample[]> {
    const total = Math.round(rate * seconds);
    const t0 = performance.now();
    const out: Promise<Sample>[] = [];
    for (let i = 0; i < total; i++) {
      const due = t0 + (i * 1000) / rate;
      const wait = due - performance.now();
      if (wait > 1) await new Promise((r) => setTimeout(r, wait));
      out.push(this.timed(pick(i), due));
    }
    return Promise.all(out);
  }

  /** Closed loop: `concurrency` workers, each sending the next request when the previous answered. */
  async closedLoop(concurrency: number, seconds: number, pick: (i: number) => Req): Promise<Sample[]> {
    const end = performance.now() + seconds * 1000;
    const out: Sample[] = [];
    let i = 0;
    await Promise.all(
      Array.from({ length: concurrency }, async () => {
        while (performance.now() < end) out.push(await this.timed(pick(i++)));
      }),
    );
    return out;
  }
}

/** Latencies of the answers that count; a 429 is the rate limit doing its job, counted apart from the errors. */
export function summarizeSamples(samples: Sample[]): Summary {
  return summarize(
    samples.filter((x) => x.ok).map((x) => x.ms),
    samples.filter((x) => !x.ok && x.status !== 429).length,
    samples.filter((x) => x.status === 429).length,
  );
}

export function byLabel(samples: Sample[]): Record<string, Summary> {
  const labels = [...new Set(samples.map((s) => s.label))];
  const rows: Record<string, Summary> = {};
  for (const l of labels) {
    const mine = samples.filter((s) => s.label === l);
    rows[l] = summarizeSamples(mine);
  }
  return rows;
}

export function table(rows: Record<string, Record<string, unknown>>, first = ''): string {
  const names = Object.keys(rows);
  if (!names.length) return '';
  const cols = [first, ...Object.keys(rows[names[0] as string] as object)];
  const lines = names.map((n) => [n, ...Object.values(rows[n] as object).map(String)]);
  const w = cols.map((c, i) => Math.max(c.length, ...lines.map((l) => (l[i] as string).length)));
  const fmt = (l: string[]) =>
    l.map((c, i) => (i === 0 ? c.padEnd(w[i] as number) : c.padStart(w[i] as number))).join('  ');
  return [fmt(cols), fmt(w.map((x) => '-'.repeat(x))), ...lines.map(fmt)].join('\n');
}
