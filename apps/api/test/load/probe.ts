// Preloaded into the API process (`node --import probe.ts src/main.ts`), so the real main.ts runs unchanged.
// It captures the event bus, the WebSocket hub and the Postgres pool when they are created and answers the
// load runner over IPC: memory, event-loop delay, listener and socket counts, pool counts, event publishing.
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { EventBus } from '@plimail/core';
import pg from 'pg';
import { WsHub } from '../../src/ws/hub.ts';

type Hubby = { clients: Set<unknown>; coalescer: Map<unknown, unknown>; wss: { clients: Set<unknown> } };
type Bus = { all: Set<unknown>; perUser: Map<string, Set<unknown>> };

let bus: EventBus | null = null;
let hub: WsHub | null = null;
let pool: pg.Pool | null = null;

const subscribe = EventBus.prototype.subscribe;
EventBus.prototype.subscribe = function (this: EventBus, ...a: Parameters<EventBus['subscribe']>) {
  bus = this;
  return subscribe.apply(this, a);
};
const attach = WsHub.prototype.attach;
WsHub.prototype.attach = function (this: WsHub, ...a: Parameters<WsHub['attach']>) {
  hub = this;
  return attach.apply(this, a);
};
const connect = pg.Pool.prototype.connect as (...a: unknown[]) => unknown;
(pg.Pool.prototype as unknown as { connect: unknown }).connect = function (this: pg.Pool, ...a: unknown[]) {
  pool = this;
  return connect.apply(this, a);
};

const loop = monitorEventLoopDelay({ resolution: 1 });
loop.enable();
let poolPeak = { total: 0, waiting: 0 };
setInterval(() => {
  if (!pool) return;
  poolPeak = {
    total: Math.max(poolPeak.total, pool.totalCount),
    waiting: Math.max(poolPeak.waiting, pool.waitingCount),
  };
}, 20).unref();

const ms = (ns: number) => Math.round(ns / 1e4) / 100;

function stats(gc: boolean) {
  if (gc) (globalThis as unknown as { gc?: () => void }).gc?.();
  const m = process.memoryUsage();
  const h = hub as unknown as Hubby | null;
  const b = bus as unknown as Bus | null;
  const cpu = process.cpuUsage();
  return {
    rssMb: Math.round(m.rss / 1048576),
    heapMb: Math.round((m.heapUsed / 1048576) * 10) / 10,
    externalMb: Math.round(m.external / 1048576),
    cpuMs: Math.round((cpu.user + cpu.system) / 1000),
    hubClients: h?.clients.size ?? -1,
    wssClients: h?.wss.clients.size ?? -1,
    coalescerTimers: h?.coalescer.size ?? -1,
    busListeners: b ? b.all.size + [...b.perUser.values()].reduce((n, s) => n + s.size, 0) : -1,
    handles: process.getActiveResourcesInfo().length,
    loop: { p50: ms(loop.percentile(50)), p99: ms(loop.percentile(99)), max: ms(loop.max) },
    pool: pool
      ? {
          total: pool.totalCount,
          idle: pool.idleCount,
          waiting: pool.waitingCount,
          peakTotal: poolPeak.total,
          peakWaiting: poolPeak.waiting,
        }
      : null,
  };
}

process.on('message', async (msg: Record<string, unknown>) => {
  const reply = (extra: object) => process.send?.({ id: msg.id, ...extra });
  switch (msg.cmd) {
    case 'stats':
      reply({ stats: stats(msg.gc === true) });
      break;
    case 'reset':
      loop.reset();
      poolPeak = { total: 0, waiting: 0 };
      reply({});
      break;
    case 'publish': {
      // `perTick` events per user every 100 ms for `seconds`; `burst` events per user at once at the end.
      const users = msg.users as string[];
      const perTick = Number(msg.perTick ?? 0);
      const burst = Number(msg.burst ?? 0);
      const ticks = Math.round(Number(msg.seconds ?? 0) * 10);
      let sent = 0;
      let seq = 0;
      const emit = (n: number) => {
        for (const u of users) {
          for (let i = 0; i < n; i++) {
            bus?.publish(u, {
              type: 'backfill_progress',
              accountId: 'load',
              synced: performance.timeOrigin + performance.now(),
              total: seq++,
            } as never);
            sent++;
          }
        }
      };
      for (let t = 0; t < ticks; t++) {
        const start = performance.now();
        emit(perTick);
        await new Promise((r) => setTimeout(r, Math.max(0, 100 - (performance.now() - start))));
      }
      if (burst) emit(burst);
      reply({ sent });
      break;
    }
    case 'hogPool': {
      // Checks `n` connections out of the pool for `holdMs`: what `n` slow queries would do.
      const held = await Promise.all(Array.from({ length: Number(msg.n) }, () => pool?.connect()));
      reply({ held: held.length });
      setTimeout(() => {
        for (const c of held) c?.release();
      }, Number(msg.holdMs)).unref();
      break;
    }
  }
});
